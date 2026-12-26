<script setup>
import { computed, onMounted, ref } from 'vue'
import { fetchTicketMessages } from '@/api/tickets'

const props = defineProps({
  phaseData: { type: Object, required: true },
  ticketId: { type: String, required: true },
  projectId: { type: String, required: true },
})

const emit = defineEmits(['transition', 'back'])

const messages = ref([])
const loading = ref(true)
const loadError = ref('')
const requestingReview = ref(false)
const blocking = ref(false)
const blockReason = ref('')
const error = ref('')

const canBlock = computed(() => (
  Array.isArray(props.phaseData?.allowedTransitions)
    ? props.phaseData.allowedTransitions.includes('blocked')
    : true
))

const statusEntries = computed(() => messages.value.map((message) => {
  const timestamp = message.createdAt || message.created_at
  const type = message.messageType === 'status' ? 'status' : 'info'
  return {
    id: message.id,
    message: message.content,
    author: message.userName || (message.userId ? `User #${message.userId}` : ''),
    time: timestamp ? new Date(timestamp).toLocaleString() : '',
    type,
  }
}))

async function loadMessages() {
  loading.value = true
  loadError.value = ''
  try {
    messages.value = await fetchTicketMessages(props.ticketId)
  } catch (e) {
    loadError.value = e.message || 'Failed to load ticket activity'
  } finally {
    loading.value = false
  }
}

async function handleRequestReview() {
  error.value = ''
  requestingReview.value = true
  try {
    emit('transition', 'review')
  } catch (e) {
    error.value = e.message || 'Failed to request review'
  } finally {
    requestingReview.value = false
  }
}

async function handleBlock() {
  error.value = ''
  blocking.value = true
  try {
    const reason = blockReason.value.trim()
    emit('transition', 'blocked', reason ? { reason } : {})
    blockReason.value = ''
  } catch (e) {
    error.value = e.message || 'Failed to mark blocked'
  } finally {
    blocking.value = false
  }
}

onMounted(loadMessages)
</script>

<template>
  <div class="phase-in-progress">
    <h2>In Progress</h2>
    <p class="phase-description">
      Monitor the agent's ticket activity. For questions that need a human answer,
      the agent will request a decision in the question inbox.
    </p>

    <div v-if="error" class="error-banner">{{ error }}</div>

    <div class="status-feed">
      <div v-if="loading" class="status-placeholder">Loading activity...</div>
      <div v-else-if="loadError" class="status-placeholder">
        <p>{{ loadError }}</p>
        <button type="button" class="btn-secondary" @click="loadMessages">Retry</button>
      </div>
      <template v-else>
        <div
          v-for="entry in statusEntries"
          :key="entry.id"
          class="status-entry"
          :class="entry.type"
        >
          <div class="status-dot"></div>
          <div class="status-text">
            <p>{{ entry.message }}</p>
            <span class="status-time">
              <template v-if="entry.author">{{ entry.author }} · </template>{{ entry.time }}
            </span>
          </div>
        </div>
        <div v-if="statusEntries.length === 0" class="status-placeholder">
          <p>No ticket activity has been recorded yet.</p>
        </div>
      </template>
    </div>

    <div v-if="canBlock" class="block-section">
      <label for="block-reason">Block reason (optional)</label>
      <input
        id="block-reason"
        v-model="blockReason"
        type="text"
        placeholder="Why is this ticket paused?"
      />
    </div>

    <div class="form-actions">
      <button @click="emit('back')" class="btn-secondary">Back</button>
      <button
        v-if="canBlock"
        @click="handleBlock"
        :disabled="blocking"
        class="btn-danger"
      >
        {{ blocking ? 'Blocking...' : 'Mark Blocked' }}
      </button>
      <button @click="handleRequestReview" :disabled="requestingReview" class="btn-primary">
        {{ requestingReview ? 'Requesting...' : 'Request Review' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.phase-in-progress {
  max-width: 700px;
}

.phase-in-progress h2 {
  margin: 0 0 8px;
  color: #1f2937;
}

.phase-description {
  color: #6b7280;
  margin-bottom: 24px;
}

.error-banner {
  padding: 12px 16px;
  background: #fee2e2;
  color: #991b1b;
  border-radius: 6px;
  margin-bottom: 20px;
  font-size: 14px;
}

.status-feed {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-bottom: 24px;
}

.status-entry {
  display: flex;
  gap: 12px;
}

.status-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #3b82f6;
  margin-top: 5px;
  flex-shrink: 0;
}

.status-entry.status .status-dot {
  background: #10b981;
}

.status-text p {
  margin: 0 0 4px;
  color: #374151;
  white-space: pre-wrap;
}

.status-time {
  font-size: 12px;
  color: #9ca3af;
}

.status-placeholder {
  text-align: center;
  padding: 24px;
  color: #9ca3af;
  font-style: italic;
}

.block-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 20px;
}

.block-section label {
  font-size: 14px;
  font-weight: 500;
  color: #374151;
}

.block-section input {
  padding: 10px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  font-size: 14px;
  font-family: inherit;
}

.form-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}

.btn-primary {
  padding: 10px 20px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
}

.btn-primary:hover:not(:disabled) {
  background: #2563eb;
}

.btn-primary:disabled,
.btn-danger:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}

.btn-danger {
  padding: 10px 20px;
  background: #f59e0b;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-danger:hover:not(:disabled) {
  background: #d97706;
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
</style>
