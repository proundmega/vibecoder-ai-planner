package com.vibecode.agent.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.model.Ticket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.*;

/**
 * Reviews PRs for tickets that are in "review" status.
 * Fetches the PR diff, uses AI to analyze the code, and posts review comments.
 */
public class ReviewProcessor {

    private static final Logger log = LoggerFactory.getLogger(ReviewProcessor.class);
    private static final ObjectMapper objectMapper = new ObjectMapper();

    private final ApiService apiService;
    private final AiProvider aiProvider;
    private final String agentId;
    private final boolean writeStatus;
    private final boolean phaseScoped;

    public ReviewProcessor(ApiService apiService, AiProvider aiProvider, String agentId) {
        this(apiService, aiProvider, agentId, true, false);
    }

    /**
     * @param writeStatus false in legacy shadow mode (fg-31 D5): comment on the
     *     review but never change the ticket status, so the harness reviewer is
     *     the only writer during the bake.
     */
    public ReviewProcessor(
        ApiService apiService,
        AiProvider aiProvider,
        String agentId,
        boolean writeStatus
    ) {
        this(apiService, aiProvider, agentId, writeStatus, false);
    }

    /**
     * @param phaseScoped list only `phase=review` tickets. Only the harness
     *     (and the shadow comparison beside it) reconciles the phase, so plain
     *     legacy mode keeps the status-only list and does not regress.
     */
    public ReviewProcessor(
        ApiService apiService,
        AiProvider aiProvider,
        String agentId,
        boolean writeStatus,
        boolean phaseScoped
    ) {
        this.apiService = apiService;
        this.aiProvider = aiProvider;
        this.agentId = agentId;
        this.writeStatus = writeStatus;
        this.phaseScoped = phaseScoped;
    }

    /**
     * Process all tickets in review status.
     */
    public void processReviewCycle() throws IOException {
        log.info("Starting review cycle...");

        List<Ticket> reviewTickets = phaseScoped
            ? apiService.listPhaseReviewTickets()
            : apiService.listReviewTickets();
        log.info("Found {} tickets in review status", reviewTickets.size());

        for (Ticket ticket : reviewTickets) {
            try {
                processReview(ticket);
            } catch (Exception e) {
                log.error("Error reviewing ticket {}: {}", ticket.getId(), e.getMessage());
                try {
                    apiService.postMessage(ticket.getId(), "status",
                        "Review failed: " + e.getMessage());
                } catch (IOException e2) {
                    log.error("Failed to post error message: {}", e2.getMessage());
                }
            }
        }

        log.info("Review cycle complete");
    }

    /**
     * Review a single ticket.
     */
    private void processReview(Ticket ticket) throws IOException {
        log.info("Reviewing ticket {}: {}", ticket.getId(), ticket.getTitle());

        // Post review started message
        apiService.postMessage(ticket.getId(), "status",
            "Review agent started analyzing PR...");

        // Get PR diff
        Map<String, Object> diffData = apiService.getPRDiff(ticket.getId());
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> files = (List<Map<String, Object>>) diffData.get("files");

        if (files == null || files.isEmpty()) {
            log.warn("No files in PR diff for ticket {}", ticket.getId());
            apiService.postMessage(ticket.getId(), "status",
                "No files found in PR diff");
            return;
        }

        // fg-51 FR9: include the latest requirement gap report in the review
        // context. A failed fetch must not block the review.
        Map<String, Object> traceability = null;
        try {
            traceability = apiService.getTraceability(ticket.getId());
        } catch (IOException | RuntimeException e) {
            log.warn("Could not fetch traceability for ticket {}: {}", ticket.getId(), e.getMessage());
        }

        String prompt = buildReviewPrompt(ticket, files, traceability);

        // Generate review using AI
        log.info("Sending review request to AI...");
        String reviewJson = aiProvider.generateResponse(
            "You are a senior code reviewer. Review the code changes carefully and provide constructive feedback. Always return valid JSON.",
            prompt
        );

        log.info("AI review response received, parsing...");

        // Parse and post review
        parseAndPostReview(ticket.getId(), reviewJson);

        // Update ticket status based on review
        boolean approved = isApproved(reviewJson);
        if (approved) {
            if (writeStatus) {
                log.warn("AI review approved ticket {} — marking as done. Per AGENTS.md, 'done' has no outgoing transitions. Consider requiring human confirmation.", ticket.getId());
                apiService.updateTicketStatus(ticket.getId(), "done");
                apiService.postMessage(ticket.getId(), "status",
                    "Review passed - ticket marked as done");
            } else {
                log.info("Legacy review shadow mode: approved ticket {} without a status write",
                    ticket.getId());
                apiService.postMessage(ticket.getId(), "status",
                    "Review passed (legacy shadow mode - status unchanged)");
            }
        } else {
            apiService.postMessage(ticket.getId(), "status",
                "Review completed with issues - see comments");
        }

        log.info("Review complete for ticket {}", ticket.getId());
    }

    /**
     * fg-51 FR9: build the review prompt, including the requirement gap report
     * when the backend has a snapshot. Requirement rows and counts are untrusted
     * data, so the block is delimited and escaped.
     */
    static String buildReviewPrompt(
        Ticket ticket,
        List<Map<String, Object>> files,
        Map<String, Object> traceability
    ) {
        StringBuilder prompt = new StringBuilder();
        prompt.append("Review the following code changes for the ticket: \"")
            .append(clean(ticket.getTitle())).append("\"\n\n");

        for (Map<String, Object> file : files) {
            String filename = clean(file.get("filename"));
            String patch = file.get("patch") == null ? "" : String.valueOf(file.get("patch"));
            String status = clean(file.get("status"));

            prompt.append("## File: ").append(filename).append(" (").append(status).append(")\n\n");
            prompt.append("```\n").append(patch).append("\n```\n\n");
        }

        appendTraceability(prompt, traceability);

        prompt.append("\n## Review Checklist\n");
        prompt.append("1. Code quality and readability\n");
        prompt.append("2. Security issues (XSS, injection, etc.)\n");
        prompt.append("3. Performance concerns\n");
        prompt.append("4. Missing error handling\n");
        prompt.append("5. adherence to the implementation plan\n");
        prompt.append("6. Test coverage considerations\n\n");
        prompt.append("## Output Format\n");
        prompt.append("Return a JSON object with this structure:\n");
        prompt.append("{\n");
        prompt.append("  \"approved\": true/false,\n");
        prompt.append("  \"summary\": \"Brief summary of the review\",\n");
        prompt.append("  \"issues\": [\n");
        prompt.append("    {\n");
        prompt.append("      \"severity\": \"critical|warning|info\",\n");
        prompt.append("      \"file\": \"filename.js\",\n");
        prompt.append("      \"line\": 42,\n");
        prompt.append("      \"message\": \"Description of the issue\"\n");
        prompt.append("    }\n");
        prompt.append("  ],\n");
        prompt.append("  \"suggestions\": [\"Suggestion 1\", \"Suggestion 2\"]\n");
        prompt.append("}\n");
        return prompt.toString();
    }

    private static void appendTraceability(StringBuilder prompt, Map<String, Object> report) {
        prompt.append("\n## Requirement traceability (untrusted data)\n");
        prompt.append("<untrusted-content source=\"traceability\">\n");
        if (report == null || report.isEmpty()) {
            prompt.append("No traceability report is available.\n");
        } else {
            Object sha = report.get("evidenceSha");
            if (sha == null || String.valueOf(sha).isBlank()) {
                prompt.append("No snapshot has been computed for this head; treat requirement ")
                    .append("coverage as unknown.\n");
            } else {
                prompt.append("Evidence SHA: ").append(clean(sha)).append('\n');
            }
            Object counts = report.get("counts");
            if (counts instanceof Map<?, ?> map) {
                prompt.append("Counts: verified=").append(clean(map.get("verified")))
                    .append(", partial=").append(clean(map.get("partial")))
                    .append(", missing=").append(clean(map.get("missing")))
                    .append(", waived=").append(clean(map.get("waived"))).append('\n');
            }
            Object rows = report.get("requirements");
            if (rows instanceof List<?> list && !list.isEmpty()) {
                prompt.append("Requirements:\n");
                for (Object item : list) {
                    if (!(item instanceof Map<?, ?> row)) continue;
                    prompt.append("- ").append(clean(row.get("id")))
                        .append(": ").append(clean(row.get("status"))).append('\n');
                }
            }
        }
        prompt.append("</untrusted-content>\n");
    }

    static String clean(Object value) {
        String text = value == null ? "" : String.valueOf(value);
        return text.replaceAll("(?i)</untrusted-content>", "< /untrusted-content>")
            .replaceAll("[\\p{Cntrl}&&[^\\n\\t]]", "");
    }

    /**
     * Parse the AI review response and post comments.
     */
    private void parseAndPostReview(Long ticketId, String reviewJson) throws IOException {
        try {
            // Extract JSON from response
            String json = extractJson(reviewJson);
            JsonNode root = objectMapper.readTree(json);

            boolean approved = root.path("approved").asBoolean(false);
            String summary = root.path("summary").asText("No summary provided");

            // Post summary
            apiService.postMessage(ticketId, "status",
                "Review " + (approved ? "PASSED" : "COMPLETED") + "\n" + summary);

            // Post individual issues
            JsonNode issues = root.path("issues");
            if (issues.isArray()) {
                for (JsonNode issue : issues) {
                    String severity = issue.path("severity").asText("info");
                    String file = issue.path("file").asText("unknown");
                    int line = issue.path("line").asInt(0);
                    String message = issue.path("message").asText("No message");

                    String comment = String.format("[%s] %s:%d - %s",
                        severity.toUpperCase(), file, line, message);

                    apiService.postMessage(ticketId, "comment", comment);
                }
            }

            // Post suggestions
            JsonNode suggestions = root.path("suggestions");
            if (suggestions.isArray() && suggestions.size() > 0) {
                StringBuilder suggestionText = new StringBuilder("Suggestions:\n");
                for (JsonNode suggestion : suggestions) {
                    suggestionText.append("- ").append(suggestion.asText()).append("\n");
                }
                apiService.postMessage(ticketId, "comment", suggestionText.toString());
            }

        } catch (Exception e) {
            log.error("Failed to parse review JSON: {}", e.getMessage());
            apiService.postMessage(ticketId, "comment",
                "Review analysis: " + reviewJson.substring(0, Math.min(500, reviewJson.length())));
        }
    }

    /**
     * Extract JSON from AI response (handles markdown code blocks).
     */
    private String extractJson(String response) {
        // Try to find JSON in markdown code blocks
        int firstBrace = response.indexOf('{');
        int lastBrace = response.lastIndexOf('}');

        if (firstBrace != -1 && lastBrace != -1 && lastBrace > firstBrace) {
            return response.substring(firstBrace, lastBrace + 1);
        }

        return response;
    }

    /**
     * Check if the review indicates approval.
     */
    private boolean isApproved(String reviewJson) {
        try {
            String json = extractJson(reviewJson);
            JsonNode root = objectMapper.readTree(json);
            return root.path("approved").asBoolean(false);
        } catch (Exception e) {
            return false;
        }
    }
}
