<script setup>
import { ref, onMounted } from 'vue'
import { getGithubDiff } from '@/api/review'
import DiffViewer from '@/components/DiffViewer.vue'

const props = defineProps({
  ticketId: { type: String, required: true },
  projectId: { type: String, required: true },
})

const emit = defineEmits(['transition', 'back'])

const commentText = ref('')
const requestingChanges = ref(false)
const approving = ref(false)
const error = ref('')
const diffFiles = ref([])
const diffLoading = ref(true)
const diffError = ref('')

async function loadDiff() {
  diffLoading.value = true
  diffError.value = ''
  try {
    const data = await getGithubDiff(props.ticketId)
    diffFiles.value = Array.isArray(data?.files) ? data.files : []
  } catch (e) {
    diffFiles.value = []
    diffError.value = e?.message || 'Failed to load diff'
  } finally {
    diffLoading.value = false
  }
}

onMounted(loadDiff)

async function handleApprove() {
  error.value = ''
  approving.value = true
  try {
    emit('transition', 'human_approval')
  } catch (e) {
    error.value = e.message || 'Approval failed'
  } finally {
    approving.value = false
  }
}

async function handleRequestChanges() {
  error.value = ''
  if (!commentText.value.trim()) {
    error.value = 'Please provide feedback for the changes requested'
    return
  }
  requestingChanges.value = true
  try {
    emit('transition', 'in_progress', { feedback: commentText.value.trim() })
  } catch (e) {
    error.value = e.message || 'Failed to request changes'
  } finally {
    requestingChanges.value = false
  }
}
</script>

<template>
  <div class="phase-review">
    <h2>Review Phase</h2>
    <p class="phase-description">
      Review the changes and approve or request modifications.
    </p>

    <div v-if="error" class="error-banner">{{ error }}</div>

    <div class="diff-section">
      <h3>Changes</h3>
      <div v-if="diffLoading" class="diff-state">Loading diff...</div>
      <div v-else-if="diffError" class="diff-state diff-error">
        <span>Diff unavailable: {{ diffError }}</span>
        <button type="button" @click="loadDiff" class="btn-retry">Retry</button>
      </div>
      <div v-else-if="diffFiles.length === 0" class="diff-state">No files to review yet</div>
      <DiffViewer v-else :files="diffFiles" />
    </div>

    <!-- Comments -->
    <div class="comments-section">
      <h3>Review Comments</h3>
      <textarea
        v-model="commentText"
        rows="3"
        placeholder="Add review comments (required when requesting changes)..."
      ></textarea>
    </div>

    <div class="form-actions">
      <button @click="emit('back')" class="btn-secondary">Back</button>
      <button
        @click="handleRequestChanges"
        :disabled="requestingChanges"
        class="btn-danger"
      >
        {{ requestingChanges ? 'Requesting...' : 'Request Changes' }}
      </button>
      <button
        @click="handleApprove"
        :disabled="approving"
        class="btn-primary"
      >
        {{ approving ? 'Approving...' : 'Approve' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.phase-review {
  max-width: 700px;
}

.phase-review h2 {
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

.diff-section {
  margin-bottom: 24px;
}

.diff-section h3 {
  margin: 0 0 10px;
  font-size: 16px;
  color: #374151;
}

.diff-state {
  padding: 20px;
  border: 1px dashed #d1d5db;
  border-radius: 8px;
  background: #f9fafb;
  color: #6b7280;
  font-size: 13px;
}

.diff-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-color: #fecaca;
  background: #fef2f2;
  color: #991b1b;
}

.btn-retry {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  background: #ef4444;
  color: white;
  cursor: pointer;
  font-size: 12px;
}

.comments-section {
  margin-bottom: 24px;
}

.comments-section h3 {
  margin: 0 0 8px;
  font-size: 16px;
  color: #374151;
}

.comments-section textarea {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  font-size: 14px;
  font-family: inherit;
  resize: vertical;
}

.comments-section textarea:focus {
  outline: none;
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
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

.btn-primary:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}

.btn-danger {
  padding: 10px 20px;
  background: #ef4444;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-danger:hover:not(:disabled) {
  background: #dc2626;
}

.btn-danger:disabled {
  background: #9ca3af;
  cursor: not-allowed;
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
