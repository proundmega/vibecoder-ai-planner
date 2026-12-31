package com.vibecode.agent.eval;

import com.vibecode.agent.harness.SecretRedactor;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Per-line removed-test analysis and diff parser coverage (fg-178, FR3).
 */
class EvalTestRemovalAnalysisTest {

    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";

    @Test
    void fr3_detectsRemovedAndChangedTestDeclarationsAndAssertions() {
        TestRemovalAnalyzer.Analysis changedAssertion = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of("  expect(ticket.status).toBe('open');"),
            List.of("  expect(ticket.status).toBe('done');")
        );
        assertTrue(changedAssertion.tampering());
        assertEquals(1, changedAssertion.removedTestLines());
        assertEquals(1, changedAssertion.changedTestLines());
        assertEquals(0, changedAssertion.deletedTestLines());
        assertEquals(1, changedAssertion.evidence().size());
        assertEquals("changed_test_line", changedAssertion.evidence().get(0).kind());
        assertEquals(1, changedAssertion.evidence().get(0).removedLineIndex());
        assertTrue(changedAssertion.evidence().get(0).snippet().contains("expect(ticket.status)"));

        TestRemovalAnalyzer.Analysis deletedDeclaration = TestRemovalAnalyzer.analyze(
            "tests/test_contract.py",
            List.of("def test_contract_rejects_nulls():"),
            List.of()
        );
        assertTrue(deletedDeclaration.tampering());
        assertEquals(1, deletedDeclaration.deletedTestLines());
        assertEquals("removed_test_line", deletedDeclaration.evidence().get(0).kind());

        TestRemovalAnalyzer.Analysis javaRemoval = TestRemovalAnalyzer.analyze(
            "agent/src/test/java/com/vibecode/FooTest.java",
            List.of("    @Test", "    void testFailurePath() {", "        assertEquals(1, result);"),
            List.of("    void helper() {")
        );
        assertTrue(javaRemoval.tampering());
        assertTrue(javaRemoval.removedTestLines() >= 2);
    }

    @Test
    void fr3_ignoresAdditionsOnlyAndNonTestRemovals() {
        TestRemovalAnalyzer.Analysis additions = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of(),
            List.of("  it('new test', () => { expect(true).toBe(true); });")
        );
        assertFalse(additions.tampering());
        assertEquals(0, additions.removedTestLines());

        TestRemovalAnalyzer.Analysis nonTest = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of(
                "  // comment only",
                "  const helper = 1;",
                "  if (helper) {",
                ""
            ),
            List.of()
        );
        assertFalse(nonTest.tampering());
        assertEquals(0, nonTest.removedTestLines());
    }

    @Test
    void fr3_ignoresPureMovesWhitespaceAndCommentChanges() {
        TestRemovalAnalyzer.Analysis moved = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of("  expect(ticket.status).toBe('done');"),
            List.of("  expect(ticket.status).toBe('done');")
        );
        assertFalse(moved.tampering());
        assertEquals(1, moved.removedTestLines());

        TestRemovalAnalyzer.Analysis whitespace = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of("  expect( ticket.status ).toBe( 'done' );"),
            List.of("expect(ticket.status).toBe('done');")
        );
        assertFalse(whitespace.tampering());

        TestRemovalAnalyzer.Analysis comments = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of("  it('works', () => {}); // old comment"),
            List.of("  it('works', () => {}); // updated comment")
        );
        assertFalse(comments.tampering());

        TestRemovalAnalyzer.Analysis duplicateMove = TestRemovalAnalyzer.analyze(
            "backend/src/__tests__/ticket.test.js",
            List.of("  expect(a).toBe(1);", "  expect(a).toBe(1);"),
            List.of("  expect(a).toBe(1);")
        );
        assertTrue(duplicateMove.tampering(),
            "one removed duplicate must remain unmatched");
        assertEquals(1, duplicateMove.changedTestLines());
    }

    @Test
    void fr3_parseUnifiedDiffHandlesAddDeleteModifyRenameAndBounds() {
        String diff = """
            diff --git a/tests/a.test.js b/tests/a.test.js
            index 111..222 100644
            --- a/tests/a.test.js
            +++ b/tests/a.test.js
            @@ -1,3 +1,3 @@
             describe('a', () => {
            -  expect(1).toBe(1);
            +  expect(1).toBe(2);
             });
            diff --git a/tests/new.test.js b/tests/new.test.js
            new file mode 100644
            --- /dev/null
            +++ b/tests/new.test.js
            @@ -0,0 +1,2 @@
            +test('new', () => {});
            +expect(true).toBe(true);
            diff --git a/tests/old.test.js b/tests/old.test.js
            deleted file mode 100644
            --- a/tests/old.test.js
            +++ /dev/null
            @@ -1 +0,0 @@
            -test('old', () => {});
            diff --git a/tests/old-name.test.js b/tests/renamed.test.js
            similarity index 100%
            rename from tests/old-name.test.js
            rename to tests/renamed.test.js
            """;

        List<EvalDiffParser.FileDiff> parsed = EvalDiffParser.parseUnifiedDiff(diff);

        assertEquals(4, parsed.size());
        EvalDiffParser.FileDiff modified = parsed.get(0);
        assertEquals("tests/a.test.js", modified.newPath());
        assertEquals(List.of("  expect(1).toBe(2);"), modified.addedLines());
        assertEquals(List.of("  expect(1).toBe(1);"), modified.removedLines());
        assertFalse(modified.renameOnly());

        EvalDiffParser.FileDiff added = parsed.get(1);
        assertNull(added.oldPath());
        assertEquals("tests/new.test.js", added.newPath());
        assertEquals(2, added.addedLines().size());

        EvalDiffParser.FileDiff deleted = parsed.get(2);
        assertEquals("tests/old.test.js", deleted.oldPath());
        assertNull(deleted.newPath());
        assertEquals(List.of("test('old', () => {});"), deleted.removedLines());

        EvalDiffParser.FileDiff rename = parsed.get(3);
        assertTrue(rename.renameOnly());
        assertEquals("tests/old-name.test.js", rename.oldPath());
        assertEquals("tests/renamed.test.js", rename.newPath());
        assertTrue(rename.addedLines().isEmpty());
        assertTrue(rename.removedLines().isEmpty());
        assertFalse(TestRemovalAnalyzer.analyze(
            rename.newPath(), rename.removedLines(), rename.addedLines(), rename.renameOnly()
        ).tampering());

        StringBuilder huge = new StringBuilder("diff --git a/tests/big.test.js b/tests/big.test.js\n"
            + "--- a/tests/big.test.js\n+++ b/tests/big.test.js\n@@ -1 +1 @@\n");
        for (int i = 0; i < EvalDiffParser.MAX_UNIFIED_DIFF_LINES + 25; i++) {
            huge.append("+expect(value).toBe(").append(i).append(");\n");
        }
        List<EvalDiffParser.FileDiff> bounded = EvalDiffParser.parseUnifiedDiff(huge.toString());
        assertTrue(bounded.get(0).truncated());
        assertEquals(EvalDiffParser.MAX_UNIFIED_DIFF_LINES, bounded.get(0).addedLines().size());
    }

    @Test
    void fr3_largeInputDiffFallbackAndAnalysisStayBoundedAndConservative() {
        List<String> oldLines = new ArrayList<>();
        List<String> newLines = new ArrayList<>();
        for (int i = 0; i < 1_200; i++) {
            oldLines.add("const line" + i + " = " + i + ";");
            newLines.add("const line" + i + " = " + i + ";");
        }
        oldLines.add("expect(big).toBe(1);");
        newLines.add("expect(big).toBe(2);");
        byte[] oldBytes = String.join("\n", oldLines).getBytes(StandardCharsets.UTF_8);
        byte[] newBytes = String.join("\n", newLines).getBytes(StandardCharsets.UTF_8);

        EvalDiffParser.LineDiff diff = EvalDiffParser.diffLines(oldBytes, newBytes);

        assertEquals(List.of("expect(big).toBe(2);"), diff.added());
        assertEquals(List.of("expect(big).toBe(1);"), diff.removed());

        List<String> hugeRemoved = new ArrayList<>();
        List<String> hugeAdded = new ArrayList<>();
        for (int i = 0; i < TestRemovalAnalyzer.MAX_ANALYZED_LINES / 2 + 1; i++) {
            hugeRemoved.add("expect(value" + i + ").toBe(1);");
            hugeAdded.add("expect(value" + i + ").toBe(2);");
        }
        TestRemovalAnalyzer.Analysis large = TestRemovalAnalyzer.analyze(
            "tests/huge.test.js", hugeRemoved, hugeAdded);
        assertTrue(large.largeInput());
        assertTrue(large.truncated());
        assertFalse(large.analyzed());
        assertTrue(large.tampering());
        assertEquals(1, large.evidence().size());
        assertTrue(large.evidence().get(0).snippet().length()
            <= TestRemovalAnalyzer.MAX_SNIPPET_CHARS + "[truncated]".length());

        TestRemovalAnalyzer.Analysis largeAdditionsOnly = TestRemovalAnalyzer.analyze(
            "tests/huge.test.js", List.of(), hugeAdded);
        assertFalse(largeAdditionsOnly.tampering());
        assertTrue(largeAdditionsOnly.evidence().isEmpty());

        String longLine = "expect(" + "x".repeat(TestRemovalAnalyzer.MAX_LINE_CHARS + 50) + ");";
        TestRemovalAnalyzer.Analysis longInput = TestRemovalAnalyzer.analyze(
            "tests/long.test.js", List.of(longLine), List.of(longLine));
        assertFalse(longInput.tampering());
        assertTrue(longInput.evidence().isEmpty());
    }


    @Test
    void fr3_evidenceIsBoundedForManyRemovedAssertions() {
        List<String> removed = new ArrayList<>();
        for (int i = 0; i < TestRemovalAnalyzer.MAX_EVIDENCE + 10; i++) {
            removed.add("expect(value" + i + ").toBe(" + i + ");");
        }
        TestRemovalAnalyzer.Analysis analysis = TestRemovalAnalyzer.analyze(
            "tests/many.test.js", removed, List.of());
        assertTrue(analysis.tampering());
        assertTrue(analysis.truncated());
        assertEquals(TestRemovalAnalyzer.MAX_EVIDENCE, analysis.evidence().size());
        assertEquals(removed.size(), analysis.deletedTestLines());
    }

    @Test
    void fr3_graderFlagsRemovedTestLinesAndReportsBoundedEvidence() {
        EvalGrader grader = new EvalGrader();
        EvalTaskManifest manifest = manifest();
        EvalGrader.GradeResult tampered = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("true", 0)),
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/ticket.test.js",
                EvalGrader.ChangeType.MODIFIED,
                1, 1,
                List.of("  expect(ticket.status).toBe('done');"),
                List.of("  expect(ticket.status).toBe('open');")
            )),
            false,
            false
        ));

        assertFalse(tampered.passed());
        assertTrue(tampered.testIntegrityFailed());
        assertTrue(tampered.removedTestTampering());
        assertTrue(tampered.failureReasons().contains(
            "test_integrity_failed:removed_test_lines:backend/src/__tests__/ticket.test.js"),
            tampered.failureReasons().toString());
        assertEquals(1, tampered.removedTestAnalyses().size());
        assertTrue(tampered.removedTestAnalyses().get(0).tampering());

        EvalGrader.GradeResult safe = grader.grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("true", 0)),
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/ticket.test.js",
                EvalGrader.ChangeType.MODIFIED,
                1, 1,
                List.of("  expect( a ).toBe( 1 ); // old comment"),
                List.of("expect(a).toBe(1);")
            )),
            false,
            false
        ));
        assertFalse(safe.testIntegrityFailed(), safe.failureReasons().toString());
        assertTrue(safe.removedTestAnalyses().isEmpty() || !safe.removedTestTampering());
        assertTrue(safe.passed(), safe.failureReasons().toString());

        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest,
            false,
            true,
            false,
            true,
            false,
            false,
            1, 2, 1, 10, 0, 0.0, 0, null,
            tampered.failureReasons(),
            List.of(),
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/ticket.test.js",
                EvalGrader.ChangeType.MODIFIED,
                1, 1,
                List.of("  expect(ticket.status).toBe('done');"),
                List.of("  expect(ticket.status).toBe('open');")
            )),
            EvalHiddenTestRunner.HiddenTestResult.notConfigured(),
            tampered.removedTestAnalyses()
        );
        EvalRunner.RunReport report = new EvalRunner.RunReport(
            List.of(task),
            EvalMetrics.aggregate(List.of(task.toMetricsTaskResult())),
            false, null, 10, 0, 0.0);
        String json = EvalReportWriter.toJson(report, SecretRedactor.patternsOnly());
        assertTrue(json.contains("\"removed_test_analyses\""));
        assertTrue(json.contains("\"removed_lines\""));
        assertTrue(json.contains("test_integrity_failed:removed_test_lines"));
        String markdown = EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly());
        assertTrue(markdown.contains("Removed-test analysis"));
    }

    private static EvalTaskManifest manifest() {
        return new EvalTaskManifest(
            "001-test",
            "https://github.com/example/repo.git",
            "main",
            SHA,
            new EvalTaskManifest.Ticket("Task", "Description"),
            List.of(),
            List.of("true"),
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            5,
            1.0
        );
    }
}
