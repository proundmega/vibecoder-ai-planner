package com.vibecode.agent.harness;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * fg-36 D8: deterministic supervisor-side lockfile regeneration.
 *
 * <p>A lockfile is derived data. When the fixer's base merge conflicts on
 * {@code package-lock.json}, the model is asked to regenerate it, but the
 * supervisor cannot rely on that: a hand-edited lockfile can be committed.
 * After the model session, the supervisor deletes the conflicted lockfile and
 * runs npm's lockfile-only install in that package directory. Verification
 * then installs from the regenerated file.</p>
 *
 * <p>Only an exact, supported basename is managed. The command is fixed, runs
 * with lifecycle scripts disabled, and the target must stay inside the
 * workspace. Other lockfiles remain the model's responsibility, so an unknown
 * package manager never gets a guessed command.</p>
 */
final class LockfileRegenerator {

    private static final Logger log = LoggerFactory.getLogger(LockfileRegenerator.class);

    static final String NPM_LOCKFILE = "package-lock.json";
    static final String NPM_COMMAND =
        "npm install --package-lock-only --ignore-scripts --no-audit --no-fund";

    private static final Set<String> MANAGED = Set.of(NPM_LOCKFILE);

    private LockfileRegenerator() {
    }

    /** One managed lockfile and the command that regenerates it. */
    record Plan(Path path, String command) {
    }

    @FunctionalInterface
    interface Runner {
        List<VerificationResult> run(List<String> commands, Duration timeout);
    }

    static boolean isManaged(String path) {
        return MANAGED.contains(basename(path));
    }

    /**
     * Build the deletion/regeneration plan for the conflicted paths the base
     * merge reported. Absolute paths, lexical escapes and unsupported lockfiles
     * are ignored; a managed path whose parent is symlinked is refused, and
     * a missing parent is skipped, so a sandbox-created symlink can never
     * redirect the delete.
     */
    static List<Plan> plan(Path repoDir, List<String> conflictedPaths) throws IOException {
        if (repoDir == null || conflictedPaths == null || conflictedPaths.isEmpty()) {
            return List.of();
        }
        Path root;
        try {
            root = repoDir.toRealPath();
        } catch (IOException e) {
            throw new IOException("lockfile_regeneration_refused: workspace is not readable", e);
        }
        Set<Path> seen = new LinkedHashSet<>();
        List<Plan> plans = new ArrayList<>();
        for (String raw : conflictedPaths) {
            if (raw == null) {
                continue;
            }
            if (raw.isBlank() || raw.startsWith("/")) {
                continue;
            }
            Path relative;
            try {
                relative = Path.of(raw);
            } catch (InvalidPathException e) {
                continue;
            }
            Path name = relative.getFileName();
            if (relative.isAbsolute() || name == null || !MANAGED.contains(name.toString())) {
                continue;
            }
            Path lexical = root.resolve(relative).normalize();
            if (lexical.equals(root) || !lexical.startsWith(root)) {
                continue;
            }
            Path parent = lexical.getParent();
            Path parentReal;
            try {
                parentReal = parent.toRealPath();
            } catch (IOException e) {
                // The parent is not present; there is nothing safe to delete.
                continue;
            }
            if (!parentReal.equals(parent)) {
                throw new IOException("lockfile_regeneration_refused: " + raw
                    + " has a symlinked parent");
            }
            Path file;
            try {
                file = WorkspacePathPolicy.resolveWritable(root, raw);
            } catch (IOException e) {
                throw new IOException("lockfile_regeneration_refused: " + raw
                    + ": " + e.getMessage(), e);
            }
            if (!seen.add(file)) {
                continue;
            }
            plans.add(new Plan(file, command(root, file.getParent())));
        }
        return List.copyOf(plans);
    }

    /**
     * Delete the managed lockfiles and run the regeneration commands. A symlink
     * is refused rather than followed, and the caller fails the run when a
     * command returns a non-zero result.
     */
    static List<VerificationResult> regenerate(
        Path repoDir,
        List<String> conflictedPaths,
        Duration timeout,
        Runner runner
    ) throws IOException {
        List<Plan> plans = plan(repoDir, conflictedPaths);
        if (plans.isEmpty()) {
            return List.of();
        }
        for (Plan plan : plans) {
            if (Files.isSymbolicLink(plan.path())) {
                throw new IOException(
                    "lockfile_regeneration_refused: " + plan.path().getFileName()
                        + " is a symlink");
            }
            if (Files.isDirectory(plan.path(), LinkOption.NOFOLLOW_LINKS)) {
                throw new IOException(
                    "lockfile_regeneration_refused: " + plan.path().getFileName()
                        + " is a directory");
            }
            Files.deleteIfExists(plan.path());
        }
        List<String> commands = plans.stream().map(Plan::command).toList();
        log.info("Regenerating {} conflicted lockfile(s) with the package manager",
            plans.size());
        return runner.run(commands, timeout);
    }

    private static String command(Path root, Path directory) {
        String install = NPM_COMMAND;
        if (directory == null || directory.equals(root)) {
            return install;
        }
        String relative = root.relativize(directory).toString();
        return "cd " + shellQuote(relative) + " && " + install;
    }

    private static String shellQuote(String value) {
        if (!value.startsWith("-") && value.matches("[A-Za-z0-9_./-]+")) {
            return value;
        }
        return "'" + value.replace("'", "'\\''") + "'";
    }

    private static String basename(String path) {
        if (path == null) {
            return "";
        }
        int slash = path.lastIndexOf('/');
        return slash >= 0 ? path.substring(slash + 1) : path;
    }
}
