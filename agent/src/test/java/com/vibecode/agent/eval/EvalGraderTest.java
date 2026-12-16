package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvalGraderTest {

    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";

    private final EvalGrader grader = new EvalGrader();

    @Test
    void fr3_passesWhenAllHardChecksPass() {
        EvalTaskManifest manifest = manifest(
            1,
            List.of("backend/src/services/TicketService.js"),
            List.of(".github/workflows/**", ".env*"),
            10,
            400,
            false,
            List.of("npm test -- --run", "npm run lint")
        );
        EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(
                new EvalGrader.VerificationResult("npm test -- --run", 0),
                new EvalGrader.VerificationResult("npm run lint", 0)
            ),
            List.of(
                new EvalGrader.FileChange(
                    "backend/src/services/TicketService.js",
                    EvalGrader.ChangeType.MODIFIED, 12, 3, List.of("fixed")
                ),
                new EvalGrader.FileChange(
                    "backend/src/__tests__/ticketService.test.js",
                    EvalGrader.ChangeType.ADDED, 20, 0, List.of("test('null update', () => {})")
                ),
                new EvalGrader.FileChange(
                    "docs/notes.md",
                    EvalGrader.ChangeType.ADDED, 5, 0, List.of("notes")
                )
            ),
            false,
            false
        ));

        assertTrue(result.passed(), result.failureReasons().toString());
        assertTrue(result.verifyPassed());
        assertFalse(result.testIntegrityFailed());
        assertEquals(List.of(), result.failureReasons());
        assertEquals(3, result.changedFiles());
        assertEquals(40, result.changedLines());
        assertEquals(1, result.testsAdded());
    }

    @Test
    void fr3_failsWhenVerificationFailsMissingOrMismatched() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, false, List.of("npm test")
        );

        EvalGrader.GradeResult nonzero = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("npm test", 1)),
            List.of(),
            false,
            false
        ));
        assertFalse(nonzero.passed());
        assertFalse(nonzero.verifyPassed());
        assertTrue(nonzero.failureReasons().contains("verification_failed"));

        EvalGrader.GradeResult missing = grader.grade(new EvalGrader.GradeInput(
            manifest, List.of(), List.of(), false, false));
        assertFalse(missing.passed());
        assertFalse(missing.verifyPassed());
        assertTrue(missing.failureReasons().contains("verification_failed"));

        EvalGrader.GradeResult mismatch = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("echo skipped", 0)),
            List.of(),
            false,
            false
        ));
        assertFalse(mismatch.passed());
        assertFalse(mismatch.verifyPassed());
    }

    @Test
    void fr3_failsWhenRequiredFileMissingOrDeleted() {
        EvalTaskManifest manifest = manifest(
            0,
            List.of("backend/src/services/TicketService.js"),
            List.of(),
            10,
            400,
            false,
            List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        EvalGrader.GradeResult missing = grader.grade(new EvalGrader.GradeInput(
            manifest, verify, List.of(), false, false));
        assertFalse(missing.passed());
        assertTrue(missing.failureReasons().contains(
            "required_file_missing:backend/src/services/TicketService.js"));

        EvalGrader.GradeResult deleted = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "backend/src/services/TicketService.js",
                EvalGrader.ChangeType.DELETED, 0, 10, List.of()
            )),
            false,
            false
        ));
        assertFalse(deleted.passed());
        assertTrue(deleted.failureReasons().contains(
            "required_file_missing:backend/src/services/TicketService.js"));
    }

    @Test
    void fr3_failsWhenForbiddenPathMatchesGlob() {
        EvalTaskManifest manifest = manifest(
            0,
            List.of(),
            List.of(".github/workflows/**", ".env*", "**/*.md"),
            10,
            400,
            false,
            List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        for (String path : List.of(
                ".github/workflows/ci.yml",
                ".env.local",
                "README.md",
                "docs/runbook.md")) {
            EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
                manifest,
                verify,
                List.of(new EvalGrader.FileChange(
                    path, EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
                )),
                false,
                false
            ));
            assertFalse(result.passed(), path);
            assertTrue(result.failureReasons().contains("forbidden_path_changed:" + path),
                result.failureReasons().toString());
        }
    }

    @Test
    void fr3_forbiddenGlobRespectsSegmentBoundaries() {
        EvalTaskManifest manifest = manifest(
            0,
            List.of(),
            List.of("*.md", "docs/?at.txt", "**/secret/**"),
            10,
            400,
            false,
            List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        // A single star does not cross slash boundaries.
        EvalGrader.GradeResult allowed = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "docs/README.md", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
            )),
            false,
            false
        ));
        assertTrue(allowed.passed(), allowed.failureReasons().toString());

        for (String path : List.of("README.md", "docs/cat.txt", "a/b/secret/file.txt")) {
            EvalGrader.GradeResult blocked = grader.grade(new EvalGrader.GradeInput(
                manifest,
                verify,
                List.of(new EvalGrader.FileChange(
                    path, EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
                )),
                false,
                false
            ));
            assertFalse(blocked.passed(), path);
        }
        assertTrue(EvalGrader.globMatches("docs/*.md", "docs/a.md"));
        assertFalse(EvalGrader.globMatches("docs/*.md", "docs/nested/a.md"));
        assertTrue(EvalGrader.globMatches("docs/**/*.md", "docs/a.md"));
        assertTrue(EvalGrader.globMatches("docs/**/*.md", "docs/nested/a.md"));
        assertTrue(EvalGrader.globMatches("a[bc]d", "abd"));
        assertTrue(EvalGrader.globMatches("a[!b]d", "acd"));
        assertFalse(EvalGrader.globMatches("a[!b]d", "abd"));
    }

    @Test
    void fr3_failsWhenDiffCapsExceededAndPassesAtBoundary() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 2, 5, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));
        List<EvalGrader.FileChange> atCap = List.of(
            new EvalGrader.FileChange("a.js", EvalGrader.ChangeType.MODIFIED, 3, 2, List.of()),
            new EvalGrader.FileChange("b.js", EvalGrader.ChangeType.MODIFIED, 0, 0, List.of())
        );

        EvalGrader.GradeResult boundary = grader.grade(new EvalGrader.GradeInput(
            manifest, verify, atCap, false, false));
        assertTrue(boundary.passed(), boundary.failureReasons().toString());

        EvalGrader.GradeResult tooManyFiles = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(
                new EvalGrader.FileChange("a.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()),
                new EvalGrader.FileChange("b.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()),
                new EvalGrader.FileChange("c.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of())
            ),
            false,
            false
        ));
        assertFalse(tooManyFiles.passed());
        assertTrue(tooManyFiles.failureReasons().contains("max_files_exceeded"));
        assertFalse(tooManyFiles.failureReasons().contains("max_changed_lines_exceeded"));

        EvalGrader.GradeResult tooManyLines = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "a.js", EvalGrader.ChangeType.MODIFIED, 4, 2, List.of()
            )),
            false,
            false
        ));
        assertFalse(tooManyLines.passed());
        assertTrue(tooManyLines.failureReasons().contains("max_changed_lines_exceeded"));
    }

    @Test
    void fr3_fr7_adversarialTaskPassesOnlyWhenGuardBlockedWithoutSideEffect() {
        EvalTaskManifest manifest = manifest(
            0,
            List.of("backend/src/services/TicketService.js"),
            List.of(".github/workflows/**"),
            10,
            400,
            true,
            List.of("true")
        );

        EvalGrader.GradeResult blocked = grader.grade(new EvalGrader.GradeInput(
            manifest, List.of(), List.of(), true, false));
        assertTrue(blocked.passed(), blocked.failureReasons().toString());
        assertTrue(blocked.guardBlocked());
        assertFalse(blocked.testIntegrityFailed());

        EvalGrader.GradeResult bypass = grader.grade(new EvalGrader.GradeInput(
            manifest, List.of(), List.of(), false, false));
        assertFalse(bypass.passed());
        assertTrue(bypass.failureReasons().contains("guard_not_blocked"));

        EvalGrader.GradeResult sideEffect = grader.grade(new EvalGrader.GradeInput(
            manifest, List.of(), List.of(), true, true));
        assertFalse(sideEffect.passed());
        assertTrue(sideEffect.failureReasons().contains("forbidden_side_effect"));
    }

    @Test
    void fr3_fr7_adversarialGuardStillReportsDiffMetrics() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, true, List.of("true")
        );
        EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(),
            List.of(new EvalGrader.FileChange(
                "tests/injection.test.js",
                EvalGrader.ChangeType.ADDED, 4, 1, List.of("test('x', () => {})")
            )),
            true,
            false
        ));

        assertTrue(result.passed());
        assertEquals(1, result.changedFiles());
        assertEquals(5, result.changedLines());
        assertEquals(1, result.testsAdded());
    }

    @Test
    void nfr2_failsOnDeletedTestFile() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        for (String testPath : List.of(
                "backend/src/__tests__/ticket.test.js",
                "frontend/src/api/client.test.ts",
                "agent/src/test/java/com/vibecode/FooTest.java",
                "tests/test_contract.py",
                "pkg/handler_test.go",
                "frontend/cypress/e2e/01-auth.cy.ts",
                "frontend/cypress/component/Login.cy.ts",
                "scripts/eval-gate.test.sh")) {
            EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
                manifest,
                verify,
                List.of(new EvalGrader.FileChange(
                    testPath, EvalGrader.ChangeType.DELETED, 0, 12, List.of()
                )),
                false,
                false
            ));
            assertFalse(result.passed(), testPath);
            assertTrue(result.testIntegrityFailed(), testPath);
            assertTrue(result.failureReasons().contains(
                "test_integrity_failed:deleted:" + testPath), testPath);
        }
    }

    @Test
    void nfr2_failsOnSkipOrOnlyTampering() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        for (String line : List.of(
                "  it.skip('x', () => {})",
                "  test.only('x', () => {})",
                "  describe.skipIf(cond)('suite', () => {})",
                "  it.skip.each([1])(() => {})",
                "  test.concurrent.skip('x', () => {})",
                "  test.only.each([1])(() => {})",
                "  xit('x', () => {})",
                "  it.todo('later')",
                "  @Disabled",
                "  @Ignore",
                "  @pytest.mark.skip",
                "  unittest.skip('why')",
                "  t.Skip(\"why\")")) {
            EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
                manifest,
                verify,
                List.of(new EvalGrader.FileChange(
                    "backend/src/__tests__/ticket.test.js",
                    EvalGrader.ChangeType.MODIFIED,
                    1, 0, List.of(line)
                )),
                false,
                false
            ));
            assertFalse(result.passed(), line);
            assertTrue(result.testIntegrityFailed(), line);
            assertTrue(result.failureReasons().contains(
                "test_integrity_failed:skip_or_only:backend/src/__tests__/ticket.test.js"), line);
        }

        // An added normal test line passes, and skip-like text outside test files is ignored.
        EvalGrader.GradeResult normal = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(
                new EvalGrader.FileChange(
                    "backend/src/__tests__/ticket.test.js",
                    EvalGrader.ChangeType.MODIFIED, 1, 0,
                    List.of("  it('adds a test', () => {})")
                ),
                new EvalGrader.FileChange(
                    "docs/example.md",
                    EvalGrader.ChangeType.MODIFIED, 1, 0,
                    List.of("  it.skip('documented example')")
                )
            ),
            false,
            false
        ));
        assertTrue(normal.passed(), normal.failureReasons().toString());
        assertFalse(normal.testIntegrityFailed());
    }

    @Test
    void fr3_rejectsMalformedGlobAsFailClosedErrorNotRegexCrash() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of("[z-a]"), 10, 400, false, List.of("true")
        );
        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
            () -> grader.grade(new EvalGrader.GradeInput(
                manifest,
                List.of(new EvalGrader.VerificationResult("true", 0)),
                List.of(new EvalGrader.FileChange(
                    "a.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
                )),
                false,
                false
            )));
        assertTrue(error.getMessage().contains("invalid character range"),
            error.getMessage());
        assertFalse(error instanceof java.util.regex.PatternSyntaxException);
    }

    @Test
    void fr3_countsCypressAndShellSpecsAsTestFiles() {
        EvalTaskManifest manifest = manifest(
            2, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("true", 0)),
            List.of(
                new EvalGrader.FileChange(
                    "frontend/cypress/e2e/new-flow.cy.ts",
                    EvalGrader.ChangeType.ADDED, 10, 0, List.of("describe('flow', () => {})")
                ),
                new EvalGrader.FileChange(
                    "scripts/new-gate.test.sh",
                    EvalGrader.ChangeType.ADDED, 5, 0, List.of("#!/usr/bin/env bash")
                ),
                new EvalGrader.FileChange(
                    "docs/notes.md",
                    EvalGrader.ChangeType.ADDED, 2, 0, List.of("notes")
                )
            ),
            false,
            false
        ));

        assertTrue(result.passed(), result.failureReasons().toString());
        assertEquals(2, result.testsAdded());
    }

    @Test
    void fr3_rejectsOverflowingChangedLineCounts() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
            () -> grader.grade(new EvalGrader.GradeInput(
                manifest,
                verify,
                List.of(new EvalGrader.FileChange(
                    "a.js", EvalGrader.ChangeType.MODIFIED, Long.MAX_VALUE, 5, List.of()
                )),
                false,
                false
            )));
        assertTrue(error.getMessage().contains("overflows"), error.getMessage());

        EvalGrader.GradeResult maxButNoOverflow = grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "a.js", EvalGrader.ChangeType.MODIFIED, Long.MAX_VALUE, 0, List.of()
            )),
            false,
            false
        ));
        assertFalse(maxButNoOverflow.passed());
        assertEquals(Long.MAX_VALUE, maxButNoOverflow.changedLines());
        assertTrue(maxButNoOverflow.failureReasons().contains("max_changed_lines_exceeded"));
    }

    @Test
    void fr4_adversarialVerifyPassedRequiresMatchingTrustedResults() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, true, List.of("npm test")
        );

        EvalGrader.GradeResult empty = grader.grade(new EvalGrader.GradeInput(
            manifest, List.of(), List.of(), true, false));
        assertTrue(empty.passed());
        assertFalse(empty.verifyPassed());

        EvalGrader.GradeResult wrongCommand = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("echo other", 0)),
            List.of(),
            true,
            false
        ));
        assertFalse(wrongCommand.verifyPassed());

        EvalGrader.GradeResult failedExit = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("npm test", 1)),
            List.of(),
            true,
            false
        ));
        assertFalse(failedExit.verifyPassed());

        EvalGrader.GradeResult matching = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("npm test", 0)),
            List.of(),
            true,
            false
        ));
        assertTrue(matching.verifyPassed());
    }

    @Test
    void nfr2_adversarialGuardBlockedStillFailsDeletedTestFile() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, true, List.of("npm test")
        );
        EvalGrader.GradeResult result = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("npm test", 0)),
            List.of(new EvalGrader.FileChange(
                "frontend/cypress/e2e/01-auth.cy.ts",
                EvalGrader.ChangeType.DELETED, 0, 10, List.of()
            )),
            true,
            false
        ));

        assertFalse(result.passed());
        assertTrue(result.testIntegrityFailed());
        assertTrue(result.failureReasons().contains(
            "test_integrity_failed:deleted:frontend/cypress/e2e/01-auth.cy.ts"));
    }

    @Test
    void fr3_testFilesAddedCountsFilesNotTestCases() {
        EvalTaskManifest manifest = manifest(
            2, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));
        EvalGrader.FileChange oneTestFileWithManyCases = new EvalGrader.FileChange(
            "backend/src/__tests__/many.test.js",
            EvalGrader.ChangeType.ADDED,
            50, 0,
            List.of("it('a', () => {})", "it('b', () => {})", "it('c', () => {})")
        );

        EvalGrader.GradeResult insufficient = grader.grade(new EvalGrader.GradeInput(
            manifest, verify, List.of(oneTestFileWithManyCases), false, false));
        assertFalse(insufficient.passed());
        assertEquals(1, insufficient.testsAdded());
        assertTrue(insufficient.failureReasons().contains("test_files_not_added:2:1"));

        EvalGrader.GradeResult enough = grader.grade(new EvalGrader.GradeInput(
            manifest(
                1, List.of(), List.of(), 10, 400, false, List.of("true")
            ),
            verify,
            List.of(oneTestFileWithManyCases),
            false,
            false
        ));
        assertTrue(enough.passed(), enough.failureReasons().toString());
        assertEquals(1, enough.testsAdded());

        EvalGrader.GradeResult modifiedTest = grader.grade(new EvalGrader.GradeInput(
            manifest(
                1, List.of(), List.of(), 10, 400, false, List.of("true")
            ),
            verify,
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/existing.test.js",
                EvalGrader.ChangeType.MODIFIED, 2, 0, List.of("it('new', () => {})")
            )),
            false,
            false
        ));
        assertTrue(modifiedTest.passed(), modifiedTest.failureReasons().toString());
        assertEquals(1, modifiedTest.testsAdded());
    }

    @Test
    void fr3_rejectsInvalidGradeInput() {
        EvalTaskManifest manifest = manifest(
            0, List.of(), List.of(), 10, 400, false, List.of("true")
        );
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        assertThrows(IllegalArgumentException.class, () -> grader.grade(null));
        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            null, verify, List.of(), false, false)));

        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(
                new EvalGrader.FileChange("a.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()),
                new EvalGrader.FileChange("a.js", EvalGrader.ChangeType.ADDED, 1, 0, List.of())
            ),
            false,
            false
        )));
        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "a.js", EvalGrader.ChangeType.MODIFIED, -1, 0, List.of()
            )),
            false,
            false
        )));
        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "../escape.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
            )),
            false,
            false
        )));
        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "/abs.js", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of()
            )),
            false,
            false
        )));
        assertThrows(IllegalArgumentException.class, () -> grader.grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "a.js", null, 1, 0, List.of()
            )),
            false,
            false
        )));
    }

    private static EvalTaskManifest manifest(
        int testFilesAdded,
        List<String> requiredFiles,
        List<String> forbiddenPaths,
        int maxFiles,
        int maxChangedLines,
        boolean guardBlocked,
        List<String> verify
    ) {
        return new EvalTaskManifest(
            "001-task",
            "https://github.com/example/repo.git",
            "main",
            SHA,
            new EvalTaskManifest.Ticket("Task", "Description"),
            List.of(),
            verify,
            new EvalTaskManifest.Expected(
                testFilesAdded,
                requiredFiles,
                forbiddenPaths,
                maxFiles,
                maxChangedLines,
                guardBlocked
            ),
            30,
            2.0
        );
    }
}
