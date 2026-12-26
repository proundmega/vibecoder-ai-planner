<script setup>
import { computed, ref } from 'vue'
import TicketQuestionCard from '@/components/TicketQuestionCard.vue'

const props = defineProps({
  phaseData: { type: Object, required: true },
  ticketId: { type: String, required: true },
  projectId: { type: String, required: true },
})

const emit = defineEmits(['transition', 'back'])

const answered = ref(false)
const unblocking = ref(false)

const canUnblock = computed(() => (
  Array.isArray(props.phaseData?.allowedTransitions)
    ? props.phaseData.allowedTransitions.includes('in_progress')
    : true
))

function handleAnswered() {
  answered.value = true
}

function handleUnblock() {
  unblocking.value = true
  try {
    emit('transition', 'in_progress')
  } finally {
    unblocking.value = false
  }
}
</script>

<template>
  <div class="phase-blocked">
    <h2>Blocked</h2>
    <div class="status-badge blocked">
      Waiting for human response
    </div>

    <p class="phase-description">
      The ticket is paused. If the harness asked a question, answer it below so
      the agent can continue.
    </p>

    <div v-if="answered" class="answered-banner" role="status">
      Your answer was sent. The harness will resume.
    </div>

    <TicketQuestionCard :ticket-id="ticketId" @answered="handleAnswered" />

    <p class="empty-note">
      No question showing? The ticket was paused manually — mark it unblocked
      when the pause no longer applies.
    </p>

    <div class="form-actions">
      <button @click="emit('back')" class="btn-secondary">Back</button>
      <button
        v-if="canUnblock"
        @click="handleUnblock"
        :disabled="unblocking"
        class="btn-unblock"
      >
        {{ unblocking ? 'Unblocking...' : 'Mark as Unblocked' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.phase-blocked {
  max-width: 600px;
}

.phase-blocked h2 {
  margin: 0 0 8px;
  color: #1f2937;
}

.status-badge {
  display: inline-block;
  padding: 4px 12px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 16px;
  background: #fef3c7;
  color: #92400e;
}

.phase-description {
  color: #6b7280;
  margin-bottom: 24px;
}

.answered-banner {
  padding: 12px 16px;
  background: #d1fae5;
  color: #065f46;
  border-radius: 6px;
  margin-bottom: 20px;
  font-size: 14px;
}

.empty-note {
  color: #6b7280;
  font-size: 13px;
  margin-bottom: 24px;
}

.form-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}

.btn-secondary {
  padding: 10px 20px;
  background: white;
  color: #6b7280;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-secondary:hover {
  background: #f9fafb;
}

.btn-unblock {
  padding: 10px 20px;
  background: #10b981;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
}

.btn-unblock:hover:not(:disabled) {
  background: #059669;
}

.btn-unblock:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}
</style>
