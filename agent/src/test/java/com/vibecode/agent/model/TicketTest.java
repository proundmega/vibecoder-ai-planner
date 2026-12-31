// FR1 (fg-170)
package com.vibecode.agent.model;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit tests for Ticket model.
 */
class TicketTest {

    @Test
    void fillMissingFromKeepsPickupFieldsAndRestoresDescription() {
        Ticket pickup = new Ticket();
        pickup.setId(7L);
        pickup.setTitle("Picked title");
        pickup.setStatus("in_progress");

        Ticket listed = new Ticket();
        listed.setId(7L);
        listed.setTitle("Listed title");
        listed.setDescription("Full description");
        listed.setProjectId(3L);
        listed.setStatus("backlog");

        pickup.fillMissingFrom(listed);

        assertEquals("in_progress", pickup.getStatus());
        assertEquals("Picked title", pickup.getTitle());
        assertEquals("Full description", pickup.getDescription());
        assertEquals(3L, pickup.getProjectId());
    }

    @Test
    void fillMissingFromIgnoresAListedTicketThatIsMissing() {
        Ticket pickup = new Ticket();
        pickup.setId(7L);

        pickup.fillMissingFrom(null);

        assertNull(pickup.getDescription());
    }

    @Test
    void testIsAvailableBacklog() {
        Ticket ticket = new Ticket();
        ticket.setStatus("backlog");
        ticket.setAssignedRuntimeId(null);
        assertTrue(ticket.isAvailable());
    }

    @Test
    void testIsNotAvailableWhenPublishedPrExists() {
        Ticket ticket = new Ticket();
        ticket.setStatus("backlog");
        ticket.setAssignedRuntimeId(null);
        ticket.setPrUrl("https://github.com/owner/repo/pull/9");

        assertFalse(ticket.isAvailable());
    }

    @Test
    void testIsAvailableInProgress() {
        Ticket ticket = new Ticket();
        ticket.setStatus("in_progress");
        ticket.setAssignedRuntimeId(null);
        assertFalse(ticket.isAvailable());
    }

    @Test
    void testIsAvailableAssigned() {
        Ticket ticket = new Ticket();
        ticket.setStatus("backlog");
        ticket.setAssignedRuntimeId(123L);
        assertFalse(ticket.isAvailable());
    }

    @Test
    void testIsNotAvailableWhenDependenciesBlockIt() {
        Ticket ticket = new Ticket();
        ticket.setStatus("backlog");
        ticket.setAssignedRuntimeId(null);
        ticket.setReady(false);

        assertFalse(ticket.isAvailable());
    }

    @Test
    void testIsLocked() {
        Ticket ticket = new Ticket();
        ticket.setAssignedRuntimeId(123L);
        assertTrue(ticket.isLocked());

        ticket.setAssignedRuntimeId(null);
        assertFalse(ticket.isLocked());
    }

    @Test
    void testInProgress() {
        Ticket ticket = new Ticket();
        ticket.setStatus("in_progress");
        assertTrue(ticket.isInProgress());

        ticket.setStatus("backlog");
        assertFalse(ticket.isInProgress());
    }

    @Test
    void readsTheReviewedShaFromCamelCaseAndSnakeCasePayloads() throws Exception {
        ObjectMapper mapper = new ObjectMapper();

        Ticket camel = mapper.readValue(
            "{\"id\":42,\"reviewedSha\":\"abcdef0123456789\"}", Ticket.class);
        Ticket snake = mapper.readValue(
            "{\"id\":42,\"reviewed_sha\":\"abcdef0123456789\"}", Ticket.class);

        assertEquals("abcdef0123456789", camel.getReviewedSha());
        assertEquals("abcdef0123456789", snake.getReviewedSha());
    }

    @Test
    void readsThePrUrlFromCamelCaseAndSnakeCasePayloads() throws Exception {
        ObjectMapper mapper = new ObjectMapper();

        Ticket camel = mapper.readValue(
            "{\"id\":42,\"prUrl\":\"https://github.com/a/b/pull/1\"}", Ticket.class);
        Ticket snake = mapper.readValue(
            "{\"id\":42,\"pr_url\":\"https://github.com/a/b/pull/1\"}", Ticket.class);

        assertEquals("https://github.com/a/b/pull/1", camel.getPrUrl());
        assertEquals("https://github.com/a/b/pull/1", snake.getPrUrl());
    }

    @Test
    void readsABackendShapedReviewTicket() throws Exception {
        ObjectMapper mapper = new ObjectMapper();

        Ticket ticket = mapper.readValue(
            "{\"id\":42,\"status\":\"review\",\"phase\":\"human_approval\","
                + "\"prUrl\":\"https://github.com/a/b/pull/1\","
                + "\"reviewedSha\":\"abcdef0123456789\"}", Ticket.class);

        assertEquals(42L, ticket.getId());
        assertEquals("https://github.com/a/b/pull/1", ticket.getPrUrl());
        assertEquals("abcdef0123456789", ticket.getReviewedSha());
        assertEquals("human_approval", ticket.getPhase());
    }

    @Test
    void readsStructuredBugFixSignalAliasesAndFillsMissingValue() throws Exception {
        ObjectMapper mapper = new ObjectMapper();

        Ticket explicitTrue = mapper.readValue(
            "{\"id\":42,\"isBugFix\":true}", Ticket.class);
        Ticket explicitFalse = mapper.readValue(
            "{\"id\":42,\"is_bug_fix\":false}", Ticket.class);
        Ticket aliasFalse = mapper.readValue(
            "{\"id\":42,\"bug_fix\":false}", Ticket.class);
        Ticket absent = mapper.readValue("{\"id\":42}", Ticket.class);

        assertEquals(Boolean.TRUE, explicitTrue.getIsBugFix());
        assertEquals(Boolean.FALSE, explicitFalse.getIsBugFix());
        assertEquals(Boolean.FALSE, aliasFalse.getIsBugFix());
        assertNull(absent.getIsBugFix());

        Ticket pickup = new Ticket();
        pickup.setId(42L);
        pickup.fillMissingFrom(explicitTrue);
        assertEquals(Boolean.TRUE, pickup.getIsBugFix());
    }

    @Test
    void testToString() {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Test ticket");
        ticket.setStatus("backlog");
        
        String str = ticket.toString();
        assertTrue(str.contains("id=42"));
        assertTrue(str.contains("Test ticket"));
        assertTrue(str.contains("backlog"));
    }
}
