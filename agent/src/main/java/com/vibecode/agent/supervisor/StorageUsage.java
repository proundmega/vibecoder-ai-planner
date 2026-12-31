package com.vibecode.agent.supervisor;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * fg-44/fg-180: bounded host disk/inode sample for the storage watermarks.
 *
 * <p>The percentages are the existing watermark inputs. fg-180 adds the host
 * free byte/inode counters without inventing values when a probe fails: an
 * unavailable metric is reported with {@code available=false} and
 * {@code free=-1}, while callers retain the last known pressure instead of
 * clearing it. Output and runtime are bounded.</p>
 */
public record StorageUsage(
    double diskPct,
    double inodePct,
    long freeBytes,
    long freeInodes,
    boolean diskAvailable,
    boolean inodeAvailable,
    String warning
) {

    public static final long UNKNOWN = -1L;
    private static final int MAX_OUTPUT_BYTES = 4096;
    private static final int MAX_LINES = 8;
    private static final int DF_TIMEOUT_SECONDS = 5;

    /** Backward-compatible constructor for callers/tests that only need the percentages. */
    public StorageUsage(double diskPct, double inodePct) {
        this(diskPct, inodePct, UNKNOWN, UNKNOWN, true, true, null);
    }

    public static StorageUsage unavailable(String warning) {
        String text = warning == null || warning.isBlank() ? "metrics unavailable" : warning;
        return new StorageUsage(0, 0, UNKNOWN, UNKNOWN, false, false, text);
    }

    public boolean available() {
        return diskAvailable && inodeAvailable;
    }

    public static StorageUsage sample(Path root) {
        return sample(root, StorageUsage::runDf);
    }

    @FunctionalInterface
    interface DfRunner {
        String run(Path root, boolean inodes) throws IOException, InterruptedException;
    }

    static StorageUsage sample(Path root, DfRunner runner) {
        Path target = existingPath(root);
        if (target == null) {
            return unavailable("df path unavailable");
        }
        Probe disk = probe(runner, target, false);
        Probe inodes = probe(runner, target, true);
        List<String> warnings = new ArrayList<>();
        if (!disk.available && disk.warning != null) warnings.add("disk: " + disk.warning);
        if (!inodes.available && inodes.warning != null) warnings.add("inodes: " + inodes.warning);
        String warning = warnings.isEmpty() ? null : String.join("; ", warnings);
        return new StorageUsage(
            disk.pct,
            inodes.pct,
            disk.available ? disk.free : UNKNOWN,
            inodes.available ? inodes.free : UNKNOWN,
            disk.available,
            inodes.available,
            warning);
    }

    private static Probe probe(DfRunner runner, Path root, boolean inodes) {
        try {
            return parse(runner.run(root, inodes), inodes);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Probe.failed("df interrupted");
        } catch (IOException | RuntimeException e) {
            String reason = "df unavailable";
            String message = e.getMessage();
            if ("timeout".equals(message)) reason = "df timed out";
            else if ("exit".equals(message)) reason = "df exited non-zero";
            return Probe.failed(reason);
        }
    }

    static Probe parse(String output, boolean inodes) {
        if (output == null || output.isBlank()) {
            return Probe.failed("df output missing");
        }
        List<String> lines = new ArrayList<>();
        for (String line : output.split("\\R")) {
            if (!line.isBlank()) {
                lines.add(line.trim());
                if (lines.size() >= MAX_LINES + 1) break;
            }
        }
        if (lines.size() < 2) {
            return Probe.failed("df output incomplete");
        }
        String[] cols = lines.get(1).split("\\s+");
        if (cols.length < 5) {
            return Probe.failed("df output incomplete");
        }
        try {
            double pct = Double.parseDouble(cols[4].replace("%", "").trim());
            if (!Double.isFinite(pct) || pct < 0 || pct > 100) {
                return Probe.failed("df percentage invalid");
            }
            long free = Long.parseLong(cols[3].trim());
            if (free < 0) {
                return Probe.failed("df free count invalid");
            }
            if (inodes) {
                return new Probe(pct, free, true, null);
            }
            long bytes = Math.multiplyExact(free, 1024L);
            return new Probe(pct, bytes, true, null);
        } catch (NumberFormatException | ArithmeticException e) {
            return Probe.failed("df output invalid");
        }
    }

    private static Path existingPath(Path root) {
        if (root == null) return null;
        Path current = root.toAbsolutePath().normalize();
        for (int depth = 0; depth < 32 && current != null; depth++) {
            if (Files.exists(current)) return current;
            current = current.getParent();
        }
        return null;
    }

    private static String runDf(Path root, boolean inodes)
        throws IOException, InterruptedException {
        ProcessBuilder builder = new ProcessBuilder(
            "df", inodes ? "-Pi" : "-Pk", root.toString());
        builder.redirectErrorStream(true);
        Process process = builder.start();
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        Thread drainer = new Thread(() -> {
            try (InputStream in = process.getInputStream()) {
                byte[] chunk = new byte[512];
                int read;
                while ((read = in.read(chunk)) != -1) {
                    int room = MAX_OUTPUT_BYTES - buffer.size();
                    if (room > 0) {
                        buffer.write(chunk, 0, Math.min(room, read));
                    }
                }
            } catch (IOException ignored) {
                // Timed-out/killed process; the bounded sample is discarded.
            }
        }, "storage-df-output");
        drainer.setDaemon(true);
        drainer.start();
        boolean finished = process.waitFor(DF_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        if (!finished) {
            process.destroyForcibly();
            process.waitFor(1, TimeUnit.SECONDS);
            drainer.join(1000);
            throw new IOException("timeout");
        }
        drainer.join(1000);
        if (process.exitValue() != 0) {
            throw new IOException("exit");
        }
        return buffer.toString(StandardCharsets.UTF_8);
    }

    record Probe(double pct, long free, boolean available, String warning) {
        static Probe failed(String warning) {
            return new Probe(0, UNKNOWN, false, warning);
        }
    }
}
