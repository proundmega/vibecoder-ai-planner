package com.vibecode.agent.service;

import com.vibecode.agent.model.Ticket;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * fg-51 FR9: the review agent reads the traceability report and feeds it to
 * the model. ReviewContextTest covers the prompt builder; this covers the
 * agent-to-backend fetch wiring.
 */
class ReviewProcessorTest {

    private Ticket ticket() {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Trace the requirement");
        ticket.setDescription("Review the change.");
        return ticket;
    }

    private Map<String, Object> diff() {
        return Map.of("files", List.of(Map.of(
            "filename", "backend/src/a.js",
            "patch", "+const a = 1;",
            "status", "modified"
        )));
    }

    private Map<String, Object> report() {
        return Map.of(
            "evidenceSha", "a".repeat(40),
            "counts", Map.of("verified", 0, "partial", 0, "missing", 1, "waived", 0),
            "requirements", List.of(Map.of("id", "FR1", "status", "missing"))
        );
    }

    private String approvedJson() {
        return "{\"approved\":true,\"summary\":\"ok\",\"issues\":[],\"suggestions\":[]}";
    }

    @Test
    void phaseScopedReviewListsOnlyTheReviewPhase() throws IOException {
        ApiService api = mock(ApiService.class);
        AiProvider ai = mock(AiProvider.class);
        when(api.listPhaseReviewTickets()).thenReturn(List.of());

        new ReviewProcessor(api, ai, "agent-1", true, true).processReviewCycle();

        verify(api).listPhaseReviewTickets();
        verify(api, never()).listReviewTickets();
    }

    @Test
    void shadowApprovalCommentsWithoutWritingStatus() throws IOException {
        ApiService api = mock(ApiService.class);
        AiProvider ai = mock(AiProvider.class);
        when(api.listReviewTickets()).thenReturn(List.of(ticket()));
        when(api.getPRDiff(42L)).thenReturn(diff());
        when(api.getTraceability(42L)).thenReturn(report());
        when(ai.generateResponse(anyString(), anyString())).thenReturn(approvedJson());

        new ReviewProcessor(api, ai, "agent-1", false).processReviewCycle();

        verify(api, never()).updateTicketStatus(anyLong(), anyString());
        verify(api).postMessage(eq(42L), eq("status"), contains("shadow"));
    }

    @Test
    void normalApprovalStillWritesDone() throws IOException {
        ApiService api = mock(ApiService.class);
        AiProvider ai = mock(AiProvider.class);
        when(api.listReviewTickets()).thenReturn(List.of(ticket()));
        when(api.getPRDiff(42L)).thenReturn(diff());
        when(api.getTraceability(42L)).thenReturn(report());
        when(ai.generateResponse(anyString(), anyString())).thenReturn(approvedJson());

        new ReviewProcessor(api, ai, "agent-1").processReviewCycle();

        verify(api).updateTicketStatus(42L, "done");
    }

    @Test
    void reviewPromptIncludesTheFetchedRequirementReport() throws IOException {
        ApiService api = mock(ApiService.class);
        AiProvider ai = mock(AiProvider.class);
        when(api.listReviewTickets()).thenReturn(List.of(ticket()));
        when(api.getPRDiff(42L)).thenReturn(diff());
        when(api.getTraceability(42L)).thenReturn(report());
        when(ai.generateResponse(anyString(), anyString())).thenReturn(approvedJson());

        new ReviewProcessor(api, ai, "agent-1").processReviewCycle();

        ArgumentCaptor<String> prompt = ArgumentCaptor.forClass(String.class);
        verify(ai).generateResponse(anyString(), prompt.capture());
        assertTrue(prompt.getValue().contains("## Requirement traceability"));
        assertTrue(prompt.getValue().contains("FR1: missing"));
        assertTrue(prompt.getValue().contains("Evidence SHA: " + "a".repeat(40)));
    }

    @Test
    void aFailedFetchStillProducesAPrompt() throws IOException {
        ApiService api = mock(ApiService.class);
        AiProvider ai = mock(AiProvider.class);
        when(api.listReviewTickets()).thenReturn(List.of(ticket()));
        when(api.getPRDiff(42L)).thenReturn(diff());
        when(api.getTraceability(42L)).thenThrow(new IOException("trace down"));
        when(ai.generateResponse(anyString(), anyString())).thenReturn(approvedJson());

        new ReviewProcessor(api, ai, "agent-1").processReviewCycle();

        ArgumentCaptor<String> prompt = ArgumentCaptor.forClass(String.class);
        verify(ai).generateResponse(anyString(), prompt.capture());
        assertTrue(prompt.getValue().contains("No traceability report is available."));
        assertFalse(prompt.getValue().contains("FR1: missing"));
    }
}
