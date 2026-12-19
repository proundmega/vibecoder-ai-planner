package com.vibecode.agent.service;

import com.vibecode.agent.model.Ticket;

/**
 * Common contract for legacy and harness ticket workers.
 */
public interface TicketWorker {
    void processTicket(Ticket ticket);

    String getCurrentTicketId();

    String getCurrentStep();

    /**
     * Terminal outcome of the last processed ticket. Legacy/mock workers may
     * return null; the lease-mode supervisor treats null as success only for
     * compatibility with non-harness test doubles, while the harness reports
     * explicit `succeeded`/failure/blocked values.
     */
    default String getLastOutcome() {
        return null;
    }
}
