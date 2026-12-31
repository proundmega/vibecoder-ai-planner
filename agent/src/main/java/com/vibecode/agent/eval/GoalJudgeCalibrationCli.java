package com.vibecode.agent.eval;

import com.vibecode.agent.harness.SecretRedactor;

import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * Offline CLI entry point for completion-judge calibration (fg-165, FR3).
 *
 * <p>Usage: {@code GoalJudgeCalibrationCli <samples.json>
 * [--output <report.json>] [--markdown <report.md>] [--help]}. Reads only the
 * supplied local sample file and never calls a model or the network. Exits 0 on
 * a successful report (including an empty/zero-label sample set), 2 on usage
 * errors and 1 on load/report failures.</p>
 */
public final class GoalJudgeCalibrationCli {

    public record Options(Path samples, Path jsonOutput, Path markdownOutput) {
    }

    private static final class UsageException extends IllegalArgumentException {
        UsageException(String message) {
            super(message);
        }
    }

    private GoalJudgeCalibrationCli() {
    }

    public static void main(String[] args) {
        int code = run(args, System.out, System.err);
        if (code != 0) {
            System.exit(code);
        }
    }

    static int run(String[] args, PrintStream out, PrintStream err) {
        if (out == null || err == null) {
            throw new IllegalArgumentException("Calibration CLI output streams are required");
        }
        Options options;
        try {
            options = parseOptions(args == null ? new String[0] : args);
        } catch (UsageException error) {
            err.println("Judge calibration CLI error: " + error.getMessage());
            printUsage(err);
            return 2;
        }
        if (options == null) {
            printUsage(out);
            return 0;
        }

        SecretRedactor redactor = SecretRedactor.patternsOnly();
        GoalJudgeCalibration calibration = new GoalJudgeCalibration();
        List<GoalJudgeCalibration.Sample> samples;
        try {
            samples = calibration.load(options.samples());
        } catch (IOException | GoalJudgeCalibration.InvalidCalibrationException error) {
            err.println("Calibration samples error: " + redactor.redact(error.getMessage()));
            return 1;
        }

        GoalJudgeCalibration.Result result;
        try {
            result = calibration.evaluate(samples);
        } catch (RuntimeException error) {
            err.println("Calibration evaluation failed: " + redactor.redact(error.getMessage()));
            return 1;
        }

        try {
            if (options.jsonOutput() == null) {
                out.println(GoalJudgeCalibration.toJson(result, redactor));
            } else {
                writeString(options.jsonOutput(), GoalJudgeCalibration.toJson(result, redactor));
                out.println("JSON report: " + options.jsonOutput());
            }
            if (options.markdownOutput() != null) {
                writeString(
                    options.markdownOutput(),
                    GoalJudgeCalibration.toMarkdown(result, redactor)
                );
                PrintStream status = options.jsonOutput() == null ? err : out;
                status.println("Markdown report: " + options.markdownOutput());
            }
        } catch (IOException | RuntimeException error) {
            err.println("Calibration report failed: " + redactor.redact(error.getMessage()));
            return 1;
        }
        return 0;
    }

    private static Options parseOptions(String[] args) {
        Path samples = null;
        Path jsonOutput = null;
        Path markdownOutput = null;
        for (int index = 0; index < args.length; index++) {
            String arg = args[index];
            if (arg == null || arg.isBlank()) {
                throw new UsageException("blank argument");
            }
            switch (arg) {
                case "--help", "-h" -> {
                    return null;
                }
                case "--output" -> jsonOutput = Path.of(requireValue(args, ++index, arg));
                case "--markdown" -> markdownOutput = Path.of(requireValue(args, ++index, arg));
                default -> {
                    if (arg.startsWith("-")) {
                        throw new UsageException("unknown option: " + arg);
                    }
                    if (samples != null) {
                        throw new UsageException("unexpected argument: " + arg);
                    }
                    samples = Path.of(arg);
                }
            }
        }
        if (samples == null) {
            throw new UsageException("samples file is required");
        }
        return new Options(samples, jsonOutput, markdownOutput);
    }

    private static String requireValue(String[] args, int index, String option) {
        if (index >= args.length || args[index] == null || args[index].startsWith("--")) {
            throw new UsageException(option + " requires a value");
        }
        return args[index];
    }

    private static void printUsage(PrintStream stream) {
        stream.println("Usage: GoalJudgeCalibrationCli <samples.json> [--output <report.json>]"
            + " [--markdown <report.md>] [--help]");
    }

    private static void writeString(Path output, String content) throws IOException {
        if (output == null) {
            throw new IllegalArgumentException("Calibration report output path is required");
        }
        Path normalized = output.toAbsolutePath().normalize();
        Path parent = normalized.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(normalized, content, StandardCharsets.UTF_8);
    }
}
