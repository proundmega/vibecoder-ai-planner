package com.vibecode.agent.supervisor;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * fg-180 (fg-59 D1): bounded, read-only live Docker image/container/log
 * inventory. It intentionally runs read-only commands only; dangling-image
 * pruning is owned by the existing {@code AGENT_IMAGE_PRUNE_ENABLED} path.
 * Every probe has a time, byte and line cap and degrades to an unavailable
 * snapshot with a safe warning instead of throwing.
 */
public final class DockerStorageInventory {

    public static final int DEFAULT_TIMEOUT_SECONDS = 5;
    public static final int DEFAULT_MAX_ENTRIES = 500;
    public static final String DEFAULT_LOG_DIR = "/var/lib/docker/containers";
    private static final int MAX_COMMAND_OUTPUT_BYTES = 64 * 1024;
    private static final int MIN_LOG_SCAN_ENTRIES = 10_000;
    private static final int MAX_LOG_SCAN_ENTRIES = 100_000;
    private static final Pattern SIZE_PATTERN =
        Pattern.compile("^([0-9]+(?:\\.[0-9]+)?)\\s*([kKMGTP]?i?B)$");

    private DockerStorageInventory() {
    }

    public record Snapshot(
        boolean dockerAvailable,
        long imageCount,
        long imageBytes,
        long containerCount,
        long containerBytes,
        long logBytes,
        boolean logsAvailable,
        boolean truncated,
        String warning
    ) {
        public static Snapshot unavailable(String warning) {
            String text = warning == null || warning.isBlank()
                ? "docker inventory unavailable" : warning;
            return new Snapshot(false, 0, 0, 0, 0, 0, false, false, text);
        }

        public Map<String, Object> toPayload() {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("dockerAvailable", dockerAvailable);
            payload.put("imageCount", Math.max(0, imageCount));
            payload.put("imageBytes", Math.max(0, imageBytes));
            payload.put("containerCount", Math.max(0, containerCount));
            payload.put("containerBytes", Math.max(0, containerBytes));
            payload.put("logBytes", Math.max(0, logBytes));
            payload.put("logsAvailable", logsAvailable);
            payload.put("truncated", truncated);
            if (warning != null && !warning.isBlank()) {
                payload.put("warning", warning);
            }
            return payload;
        }
    }

    public record Result(int exitCode, List<String> lines, boolean truncated) {
    }

    @FunctionalInterface
    public interface CommandRunner {
        Result run(List<String> command, int timeoutSeconds, int maxBytes, int maxLines)
            throws IOException, InterruptedException;
    }

    public static Snapshot collect(Map<String, String> env) {
        return collect(env, DockerStorageInventory::runCommand);
    }

    static Snapshot collect(Map<String, String> env, CommandRunner runner) {
        Map<String, String> source = env == null ? Map.of() : env;
        int timeoutSeconds = boundedInt(
            source, "AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS", DEFAULT_TIMEOUT_SECONDS, 1, 60);
        int maxEntries = boundedInt(
            source, "AGENT_DOCKER_INVENTORY_MAX_ENTRIES", DEFAULT_MAX_ENTRIES, 1, 5000);
        String logDir = firstNonBlank(
            source.get("AGENT_DOCKER_LOG_DIR"), DEFAULT_LOG_DIR);

        boolean dockerAvailable = true;
        boolean truncated = false;
        long imageCount = 0;
        long imageBytes = 0;
        long containerCount = 0;
        long containerBytes = 0;
        String warning = null;

        try {
            Result images = runner.run(
                List.of("docker", "images", "--no-trunc", "--format", "{{.ID}}|{{.Size}}"),
                timeoutSeconds, MAX_COMMAND_OUTPUT_BYTES, maxEntries);
            truncated |= images.truncated();
            if (images.exitCode() != 0) {
                dockerAvailable = false;
                warning = "docker image inventory failed";
            } else {
                Counted counted = countImages(images.lines(), maxEntries);
                imageCount = counted.count;
                imageBytes = counted.bytes;
                truncated |= counted.truncated;
            }
            if (dockerAvailable) {
                Result containers = runner.run(
                    List.of("docker", "ps", "-a", "--no-trunc", "--format", "{{.ID}}|{{.Size}}"),
                    timeoutSeconds, MAX_COMMAND_OUTPUT_BYTES, maxEntries);
                truncated |= containers.truncated();
                if (containers.exitCode() != 0) {
                    dockerAvailable = false;
                    warning = "docker container inventory failed";
                } else {
                    Counted counted = countContainers(containers.lines(), maxEntries);
                    containerCount = counted.count;
                    containerBytes = counted.bytes;
                    truncated |= counted.truncated;
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            dockerAvailable = false;
            warning = "docker inventory interrupted";
        } catch (IOException | RuntimeException e) {
            dockerAvailable = false;
            warning = "docker inventory unavailable";
        }

        LogTotals logs = scanLogs(Paths.get(logDir), maxEntries);
        truncated |= logs.truncated;
        if (!logs.available) {
            warning = warning == null
                ? "container log inventory unavailable"
                : warning + "; container log inventory unavailable";
        }
        if (truncated && warning == null) {
            warning = "inventory output truncated";
        }
        if (!dockerAvailable) {
            imageCount = 0;
            imageBytes = 0;
            containerCount = 0;
            containerBytes = 0;
        }
        return new Snapshot(
            dockerAvailable,
            imageCount,
            imageBytes,
            containerCount,
            containerBytes,
            logs.bytes,
            logs.available,
            truncated,
            warning);
    }

    private record Counted(long count, long bytes, boolean truncated) {
    }

    private static Counted countImages(List<String> lines, int maxEntries) {
        long count = 0;
        long bytes = 0;
        boolean truncated = false;
        if (lines == null) return new Counted(0, 0, false);
        for (String line : lines) {
            if (line == null || line.isBlank()) continue;
            if (count >= maxEntries) {
                truncated = true;
                break;
            }
            count++;
            String[] parts = line.split("\\|", 2);
            if (parts.length == 2) {
                bytes = saturatedAdd(bytes, parseSizeBytes(parts[1]));
            }
        }
        return new Counted(count, bytes, truncated);
    }

    private static Counted countContainers(List<String> lines, int maxEntries) {
        long count = 0;
        long bytes = 0;
        boolean truncated = false;
        if (lines == null) return new Counted(0, 0, false);
        for (String line : lines) {
            if (line == null || line.isBlank()) continue;
            if (count >= maxEntries) {
                truncated = true;
                break;
            }
            count++;
            String[] parts = line.split("\\|", 2);
            if (parts.length == 2) {
                String size = parts[1].trim();
                int space = size.indexOf(' ');
                if (space > 0) size = size.substring(0, space);
                bytes = saturatedAdd(bytes, parseSizeBytes(size));
            }
        }
        return new Counted(count, bytes, truncated);
    }

    static long parseSizeBytes(String raw) {
        if (raw == null) return 0;
        String value = raw.trim();
        int space = value.indexOf(' ');
        if (space > 0) value = value.substring(0, space);
        Matcher matcher = SIZE_PATTERN.matcher(value);
        if (!matcher.matches()) return 0;
        try {
            double number = Double.parseDouble(matcher.group(1));
            long multiplier = switch (matcher.group(2).toUpperCase(Locale.ROOT)) {
                case "B" -> 1L;
                case "KB", "KIB" -> 1024L;
                case "MB", "MIB" -> 1024L * 1024L;
                case "GB", "GIB" -> 1024L * 1024L * 1024L;
                case "TB", "TIB" -> 1024L * 1024L * 1024L * 1024L;
                case "PB", "PIB" -> 1024L * 1024L * 1024L * 1024L * 1024L;
                default -> 0L;
            };
            double bytes = number * multiplier;
            if (!Double.isFinite(bytes) || bytes < 0) return 0;
            if (bytes >= Long.MAX_VALUE) return Long.MAX_VALUE;
            return Math.round(bytes);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static long saturatedAdd(long left, long right) {
        if (right <= 0) return left;
        if (left > Long.MAX_VALUE - right) return Long.MAX_VALUE;
        return left + right;
    }

    record LogTotals(long bytes, boolean available, boolean truncated) {
    }

    private static int logScanLimit(int maxEntries) {
        long scaled = Math.max(MIN_LOG_SCAN_ENTRIES, (long) maxEntries * 20L);
        return (int) Math.min(MAX_LOG_SCAN_ENTRIES, scaled);
    }

    static LogTotals scanLogs(Path dir, int maxEntries) {
        return scanLogs(dir, maxEntries, logScanLimit(maxEntries));
    }

    static LogTotals scanLogs(Path dir, int maxEntries, int maxVisitedEntries) {
        if (dir == null || !Files.isDirectory(dir)) {
            return new LogTotals(0, false, false);
        }
        long bytes = 0;
        int matched = 0;
        int visited = 0;
        int visitLimit = Math.max(1, maxVisitedEntries);
        boolean truncated = false;
        try (Stream<Path> stream = Files.walk(dir, 2)) {
            var iterator = stream.iterator();
            while (iterator.hasNext()) {
                Path path = iterator.next();
                if (visited >= visitLimit) {
                    truncated = true;
                    break;
                }
                visited++;
                try {
                    if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                        && path.getFileName().toString().endsWith("-json.log")) {
                        if (matched >= maxEntries) {
                            truncated = true;
                            break;
                        }
                        matched++;
                        long size = Files.readAttributes(
                            path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).size();
                        bytes = saturatedAdd(bytes, Math.max(0, size));
                    }
                } catch (IOException ignored) {
                    // Skip an unreadable entry; the inventory is best-effort.
                }
            }
            return new LogTotals(bytes, true, truncated);
        } catch (IOException | RuntimeException e) {
            return new LogTotals(0, false, false);
        }
    }

    static Result runCommand(List<String> command, int timeoutSeconds, int maxBytes, int maxLines)
        throws IOException, InterruptedException {
        ProcessBuilder builder = new ProcessBuilder(command);
        builder.redirectErrorStream(true);
        Process process = builder.start();
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        AtomicBoolean truncated = new AtomicBoolean();
        Thread drainer = new Thread(() -> {
            try (InputStream in = process.getInputStream()) {
                byte[] chunk = new byte[4096];
                int read;
                while ((read = in.read(chunk)) != -1) {
                    int room = maxBytes - buffer.size();
                    if (room > 0) {
                        buffer.write(chunk, 0, Math.min(room, read));
                    }
                    if (read > Math.max(0, room)) {
                        truncated.set(true);
                    }
                }
            } catch (IOException ignored) {
                // Process destroyed on timeout or closed pipe.
            }
        }, "storage-docker-inventory-output");
        drainer.setDaemon(true);
        drainer.start();
        boolean finished = process.waitFor(Math.max(1, timeoutSeconds), TimeUnit.SECONDS);
        if (!finished) {
            process.destroyForcibly();
            process.waitFor(1, TimeUnit.SECONDS);
            drainer.join(1000);
            throw new IOException("timeout");
        }
        drainer.join(1000);
        String output = buffer.toString(StandardCharsets.UTF_8);
        List<String> lines = new ArrayList<>();
        if (maxLines > 0) {
            for (String line : output.split("\\R")) {
                if (lines.size() >= maxLines) {
                    truncated.set(true);
                    break;
                }
                lines.add(line);
            }
        }
        return new Result(process.exitValue(), lines, truncated.get());
    }

    private static int boundedInt(
        Map<String, String> env, String key, int fallback, int min, int max
    ) {
        String raw = env.get(key);
        if (raw == null || raw.isBlank()) return fallback;
        try {
            long parsed = Long.parseLong(raw.trim());
            if (parsed < min) return min;
            if (parsed > max) return max;
            return (int) parsed;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String firstNonBlank(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.trim();
    }
}
