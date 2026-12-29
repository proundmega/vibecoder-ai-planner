package com.vibecode.agent.harness;

import com.vibecode.agent.service.GitHubService;

import java.io.IOException;
import java.util.List;
import java.util.Map;

/**
 * Publishes a bounded behavioral QA report on the reviewed PR (fg-159 FR4).
 * The production implementation posts a COMMENT-only review; it never approves
 * or merges.
 */
public interface QaReportPublisher {

    PublishResult publish(QaJob job, QaResultParser.Report report,
                          Map<String, Object> evidence) throws IOException;

    record PublishResult(long reviewId, boolean adopted) {
    }

    /** GitHub COMMENT review publisher with marker-based idempotency. */
    final class GitHubPublisher implements QaReportPublisher {
        static final int MAX_BODY_CHARS = 60_000;
        private final GitHubService gitHub;
        private final SecretRedactor redactor;

        public GitHubPublisher(GitHubService gitHub, SecretRedactor redactor) {
            if (gitHub == null) throw new IllegalArgumentException("GitHubService is required");
            this.gitHub = gitHub;
            this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        }

        @Override
        public PublishResult publish(QaJob job, QaResultParser.Report report,
                                     Map<String, Object> evidence) throws IOException {
            int pullNumber = pullNumber(job.prUrl());
            if (pullNumber <= 0) {
                throw new IOException("QA report requires a pull request URL");
            }
            String sha = job.headSha();
            if (sha == null || !sha.matches("^[0-9a-f]{40}([0-9a-f]{24})?$")) {
                throw new IOException("QA report requires a valid head SHA");
            }
            String marker = marker(job.id());
            for (GitHubService.PullRequestReview review
                : gitHub.listPullRequestReviews(pullNumber)) {
                if (sha.equalsIgnoreCase(review.commitId())
                    && "COMMENTED".equalsIgnoreCase(review.state())
                    && review.body() != null && review.body().startsWith(marker)) {
                    return new PublishResult(review.id(), true);
                }
            }
            String head = gitHub.getPullRequestHeadSha(pullNumber);
            if (head == null || !sha.equalsIgnoreCase(head.trim())) {
                throw new IOException("PR head moved from " + sha + " to "
                    + (head == null ? "unknown" : head.trim()));
            }
            long reviewId = gitHub.createPullRequestReview(
                pullNumber, sha, body(marker, redactor, report, evidence));
            return new PublishResult(reviewId, false);
        }

        static String marker(String jobId) {
            return "<!-- vibecode-qa:" + (jobId == null ? "" : jobId.trim()) + " -->";
        }

        static String body(String marker, SecretRedactor redactor,
                           QaResultParser.Report report, Map<String, Object> evidence) {
            StringBuilder body = new StringBuilder();
            body.append(marker).append("\n\n## Behavioral QA report\n\n");
            body.append("**Verdict:** ").append(report.verdict().toUpperCase()).append("\n\n");
            body.append(redactor.redact(report.summary())).append("\n\n");
            appendList(body, "Covered behavior", report.coveredBehavior(), redactor);
            if (!report.evidence().isEmpty()) {
                body.append("### Evidence\n\n");
                for (Map<String, Object> item : report.evidence()) {
                    body.append("- ");
                    int index = 0;
                    for (Map.Entry<String, Object> entry : item.entrySet()) {
                        if (index++ > 0) body.append("; ");
                        body.append(entry.getKey()).append(": ")
                            .append(redactor.redact(String.valueOf(entry.getValue())));
                    }
                    body.append('\n');
                }
                body.append('\n');
            }
            appendList(body, "Edge cases", report.edgeCases(), redactor);
            appendList(body, "Limitations", report.limitations(), redactor);
            if (evidence != null && !evidence.isEmpty() && evidence.get("command_outcomes") != null) {
                body.append("### Supervisor command outcomes\n\n");
                body.append(redactor.redact(String.valueOf(evidence.get("command_outcomes"))));
                body.append("\n\n");
            }
            if (body.length() > MAX_BODY_CHARS) {
                return body.substring(0, MAX_BODY_CHARS) + "\n\n[QA report truncated]";
            }
            return body.toString();
        }

        private static void appendList(StringBuilder body, String title,
                                       List<String> values, SecretRedactor redactor) {
            if (values == null || values.isEmpty()) return;
            body.append("### ").append(title).append("\n\n");
            for (String value : values) {
                body.append("- ").append(redactor.redact(value)).append('\n');
            }
            body.append('\n');
        }

        private static int pullNumber(String prUrl) {
            if (prUrl == null) return -1;
            java.util.regex.Matcher matcher = java.util.regex.Pattern
                .compile("/(?:pull|pulls|merge_requests)/(\\d+)").matcher(prUrl);
            return matcher.find() ? Integer.parseInt(matcher.group(1)) : -1;
        }
    }
}
