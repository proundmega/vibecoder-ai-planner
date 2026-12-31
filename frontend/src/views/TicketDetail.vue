<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { fetchTicket, updateTicket, addComment, fetchComments, deleteTicket, archiveTicket, restoreTicket, dependencyBlockedMessage, fetchReadiness, readinessIssueSummary } from '@/api/tickets'
import { getTicketApprovals, createApproval } from '@/api/approvals'
import { fetchAttachments, uploadAttachment, deleteAttachment } from '@/api/ticketAttachments'
import { listPlanningFiles, getPlanningFile, upsertPlanningFile, applyTemplate, updatePlanningStatus } from '@/api/ticketPlanning'
import { getTicketPlanningUsage, getPlanningFileUsage } from '@/api/client'
import { listTemplates } from '@/api/templates'
import TicketEditModal from '@/components/TicketEditModal.vue'
import VButton from '@/components/VButton.vue'
import TicketQuestionCard from '@/components/TicketQuestionCard.vue'
import ReadinessPanel from '@/components/ReadinessPanel.vue'
import TicketAutonomyPanel from '@/components/TicketAutonomyPanel.vue'
import TraceabilityPanel from '@/components/TraceabilityPanel.vue'
import TicketCiPanel from '@/components/TicketCiPanel.vue'
import QaVerificationPanel from '@/components/QaVerificationPanel.vue'
import TicketMergeAction from '@/components/TicketMergeAction.vue'
import WorkOperationsPanel from '@/components/WorkOperationsPanel.vue'
import PlanningDraftPanel from '@/components/PlanningDraftPanel.vue'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const ticket = ref(null)
const ciRefreshKey = ref(0)
const mergeNotice = ref(null)
const loading = ref(true)
const error = ref(null)
const notice = ref(null)
const newComment = ref('')
const comments = ref([])
// The board sends `?edit=1` after creating a ticket so the user lands in the
// Edit Ticket view by default. Opening is deferred until the ticket is loaded
// so ownership-based permission checks can run.
const showEditModal = ref(false)
const showDeleteConfirm = ref(false)
const showArchiveConfirm = ref(false)
const deleting = ref(false)
const archiving = ref(false)
const restoring = ref(false)
const deleteError = ref(null)
const attachments = ref([])
const uploading = ref(false)
const uploadError = ref('')
const modalError = ref('')

const ticketId = route.params.ticketId
const approvals = ref([])
const approving = ref(false)

// Planning state
const planningFiles = ref([])
const planningLoading = ref(false)
const planningError = ref(null)
const planningSuccess = ref(null)
const editingFile = ref(null)
const editingContent = ref('')
const savingFile = ref(false)
const applyingTemplate = ref(false)
const showTemplateSelect = ref(false)
const selectedTemplate = ref('')
const planningStatus = ref('')
const customTemplates = ref([])
const readiness = ref(null)

// Planning usage state
const planningUsage = ref(null)
const planningUsageLoading = ref(false)
const planningUsageError = ref(null)

// Per-file usage state
const expandedFiles = ref({})
const fileUsageData = ref({})
const fileUsageLoading = ref({})
const fileUsageError = ref({})

const validTransitions = {
  backlog: ['in_progress'],
  in_progress: ['review', 'backlog'],
  review: ['done', 'backlog'],
  done: []
}

const hasPendingApproval = computed(() => {
  return approvals.value.some(a => a.status === 'pending')
})

const canUpdate = () => {
  if (!authStore.user.value || !ticket.value || ticket.value.archivedAt) return false
  if (authStore.canUpdateTicket()) return true
  if (authStore.hasRole('user') && ticket.value?.ownerId === authStore.user.value.id) return true
  return false
}

const canDelete = () => {
  if (!authStore.user.value) return false
  if (authStore.canDeleteTicket()) return true
  if (authStore.hasRole('user') && ticket.value?.ownerId === authStore.user.value.id) return true
  return false
}

const canApproveReadiness = () => authStore.hasPermission('TICKET_READINESS_APPROVE')
const canOverrideReadiness = () => authStore.hasPermission('TICKET_READINESS_OVERRIDE')
const canVetoAutonomy = () => authStore.hasPermission('TICKET_STATUS_CHANGE')
const canViewWork = () => {
  if (typeof authStore.isSuperAdmin === 'function' && authStore.isSuperAdmin()) return true
  if (typeof authStore.hasAnyPermission === 'function') {
    return authStore.hasAnyPermission(['TICKET_READ', 'PROJECT_READ'])
  }
  if (typeof authStore.hasPermission === 'function') {
    return Boolean(authStore.hasPermission('TICKET_READ') || authStore.hasPermission('PROJECT_READ'))
  }
  return false
}
const canApproveWork = () => {
  if (typeof authStore.isSuperAdmin === 'function' && authStore.isSuperAdmin()) return true
  if (typeof authStore.hasAnyPermission === 'function') {
    return authStore.hasAnyPermission(['TICKET_UPDATE', 'PROJECT_UPDATE'])
  }
  if (typeof authStore.hasPermission === 'function') {
    return Boolean(authStore.hasPermission('TICKET_UPDATE') || authStore.hasPermission('PROJECT_UPDATE'))
  }
  return false
}

async function loadReadiness() {
  try {
    readiness.value = await fetchReadiness(ticketId)
    if (readiness.value?.planningStatus) {
      planningStatus.value = readiness.value.planningStatus
    }
  } catch (err) {
    console.error('Failed to load readiness:', err)
    readiness.value = null
  }
}

onMounted(async () => {
  try {
    ticket.value = await fetchTicket(ticketId)
    if (ticket.value?.externalMerge) mergeNotice.value = 'This was merged externally.'
    if (!ticket.value) {
      error.value = 'Ticket not found'
    } else {
      // Decide the auto-open immediately: it only depends on the ticket and
      // permissions, not on comments/attachments/planning. This also survives
      // a failure in any of those unrelated fetches.
      if (route.query.edit === '1') {
        if (canUpdate()) {
          showEditModal.value = true
        } else {
          stripEditQuery()
        }
      }
      comments.value = await fetchComments(ticketId)
      approvals.value = await getTicketApprovals(ticketId)
      attachments.value = await fetchAttachments(ticketId)
      await loadPlanning()
      await loadReadiness()
      await loadPlanningUsage()
    }
  } catch (e) {
    console.error('Failed to load ticket:', e)
    error.value = e.message || 'Failed to load ticket'
  } finally {
    loading.value = false
  }
})

async function changeStatus(newStatus) {
  if (!ticket.value) return
  
  const currentStatus = ticket.value.status
  const allowed = validTransitions[currentStatus]
  notice.value = null
  
  if (!allowed?.includes(newStatus)) {
    error.value = `Cannot transition from ${currentStatus} to ${newStatus}`
    return
  }
  
  try {
    await updateTicket(ticket.value.id, { status: newStatus })
    ticket.value.status = newStatus
    error.value = null

    // Dependencies may have completed since the page loaded, so refresh the
    // readiness fields after a successful start/transition.
    const fresh = await fetchTicket(ticket.value.id)
    if (fresh) {
      ticket.value.status = fresh.status
      ticket.value.ready = fresh.ready
      ticket.value.blockedBy = fresh.blockedBy
    }
    await loadReadiness()
  } catch (err) {
    console.error('Failed to update status:', err)
    const blocked = dependencyBlockedMessage(err?.details)
    const readinessIssues = readinessIssueSummary(err?.details)
    error.value = blocked
      ? `Cannot start: blocked by ${blocked}`
      : (readinessIssues
          ? `Ticket is not ready: ${readinessIssues}`
          : 'Failed to update status: ' + err.message)
    await loadReadiness()
  }
}

async function requestApproval() {
  if (!ticket.value) return
  approving.value = true
  error.value = null
  notice.value = null
  
  try {
    const approval = await createApproval(ticket.value.id)
    approvals.value.push(approval)
    notice.value = 'Approval request submitted. Awaiting review.'
  } catch (err) {
    console.error('Failed to request approval:', err)
    error.value = err.message || 'Failed to request approval'
  } finally {
    approving.value = false
  }
}

function stripEditQuery() {
  if (route.query.edit !== undefined) {
    const query = { ...route.query }
    delete query.edit
    router.replace({ query })
  }
}

function closeEditModal() {
  showEditModal.value = false
  stripEditQuery()
}

async function handleEditSaved(updates) {
  if (ticket.value) {
    Object.assign(ticket.value, updates)
    error.value = null
    notice.value = null
    // assigneeName is derived from the assignee_id join, so refetch when the
    // assignment changed instead of leaving the header stale.
    if (updates.assigneeId !== undefined) {
      const fresh = await fetchTicket(ticket.value.id)
      if (fresh) ticket.value = fresh
    }
  }
}

async function handleDelete() {
  deleting.value = true
  showDeleteConfirm.value = false
  deleteError.value = null
  notice.value = null

  try {
    await deleteTicket(ticket.value.id)
    router.push(`/projects/${route.params.id}/tickets`)
  } catch (err) {
    console.error('Failed to delete ticket:', err)
    // Keep the confirmation closed and surface the failure in the page, rather
    // than reopening the modal over the error.
    deleteError.value = 'Failed to delete ticket: ' + err.message
    deleting.value = false
    if (err.status === 409) {
      // A concurrent transition won the race; refresh so the page reflects the
      // real status and the Delete button/hint are correct.
      const fresh = await fetchTicket(ticket.value.id)
      if (fresh) ticket.value = fresh
    }
  }
}

async function handleArchive() {
  archiving.value = true
  showArchiveConfirm.value = false
  deleteError.value = null
  notice.value = null

  try {
    await archiveTicket(ticket.value.id)
    router.push(`/projects/${route.params.id}/tickets`)
  } catch (err) {
    console.error('Failed to archive ticket:', err)
    deleteError.value = 'Failed to archive ticket: ' + err.message
    archiving.value = false
  }
}

async function handleRestore() {
  restoring.value = true
  deleteError.value = null
  notice.value = null

  try {
    await restoreTicket(ticket.value.id)
    const fresh = await fetchTicket(ticket.value.id)
    if (fresh) ticket.value = fresh
    notice.value = 'Ticket restored to the board.'
  } catch (err) {
    console.error('Failed to restore ticket:', err)
    deleteError.value = 'Failed to restore ticket: ' + err.message
  } finally {
    restoring.value = false
  }
}

async function addCommentText() {
  if (!newComment.value.trim() || !ticket.value) return
  error.value = null
  notice.value = null
  try {
    const comment = await addComment(ticket.value.id, newComment.value.trim())
    if (comment) {
      comments.value.push(comment)
    }
    newComment.value = ''
  } catch (err) {
    console.error('Failed to add comment:', err)
    error.value = 'Failed to add comment'
  }
}

const MAX_UPLOAD_SIZE = 10 * 1024 * 1024 // 10 MB

async function handleFileUpload(event) {
  const file = event.target.files[0]
  if (!file || !ticket.value) return
  uploading.value = true
  uploadError.value = ''
  notice.value = null
  try {
    await uploadAttachment(ticket.value.id, file)
    attachments.value = await fetchAttachments(ticket.value.id)
    event.target.value = ''
  } catch (err) {
    console.error('Failed to upload file:', err)
    if (err.status === 413) {
      uploadError.value = `File too large. Maximum allowed size is ${formatFileSize(MAX_UPLOAD_SIZE)}.`
    } else {
      uploadError.value = err.message || 'Failed to upload file'
    }
  } finally {
    uploading.value = false
  }
}

async function handleDeleteAttachment(attachmentId) {
  if (!ticket.value) return
  notice.value = null
  try {
    await deleteAttachment(ticket.value.id, attachmentId)
    attachments.value = attachments.value.filter(a => a.id !== attachmentId)
  } catch (err) {
    console.error('Failed to delete attachment:', err)
    uploadError.value = err.message || 'Failed to delete attachment'
  }
}

function formatFileSize(bytes) {
  if (!bytes) return '0 B'
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + sizes[i]
}

function downloadAttachment(attachment) {
  const token = localStorage.getItem('vibecode_token')
  const url = `/api/v1/attachments/${attachment.id}?ticketId=${ticketId}`
  fetch(url, {
    headers: { 'Authorization': `Bearer ${token}` }
  })
    .then(res => {
      if (!res.ok) throw new Error('Download failed')
      return res.blob()
    })
    .then(blob => {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = attachment.filename
      link.click()
      URL.revokeObjectURL(link.href)
    })
    .catch(err => {
      console.error('Failed to download attachment:', err)
      uploadError.value = 'Failed to download attachment'
    })
}

async function loadPlanning() {
  planningLoading.value = true
  planningError.value = null
  try {
    planningFiles.value = await listPlanningFiles(ticketId)
    if (planningFiles.value.length > 0) {
      const mainFile = planningFiles.value.find(f => f.key === 'planning.md') || planningFiles.value[0]
      planningStatus.value = mainFile.status || ''
      if (!ticket.value?.archivedAt) {
        const content = await getPlanningFile(ticketId, mainFile.key)
        editingFile.value = mainFile
        editingContent.value = content?.content || ''
      }
    }
  } catch (err) {
    console.error('Failed to load planning:', err)
  } finally {
    planningLoading.value = false
  }
}

async function handleApplyTemplate() {
  if (!selectedTemplate.value) return
  applyingTemplate.value = true
  modalError.value = ''
  planningError.value = null
  planningSuccess.value = null
  notice.value = null
  try {
    await applyTemplate(ticketId, selectedTemplate.value)
    planningSuccess.value = `Template "${selectedTemplate.value}" applied successfully`
    await loadPlanning()
    await loadReadiness()
    showTemplateSelect.value = false
    selectedTemplate.value = ''
  } catch (err) {
    modalError.value = err.message || 'Failed to apply template'
  } finally {
    applyingTemplate.value = false
  }
}

async function handleSaveFile() {
  if (!editingFile.value || !editingContent.value.trim()) return
  savingFile.value = true
  planningError.value = null
  planningSuccess.value = null
  notice.value = null
  try {
    await upsertPlanningFile(ticketId, editingFile.value.key, editingContent.value)
    planningSuccess.value = 'Planning file saved'
    await loadPlanning()
    await loadReadiness()
    editingFile.value = null
    editingContent.value = ''
  } catch (err) {
    planningError.value = err.message || 'Failed to save planning file'
  } finally {
    savingFile.value = false
  }
}

async function handleUpdateStatus(status) {
  if (!editingFile.value) return
  notice.value = null
  try {
    await updatePlanningStatus(ticketId, status)
    planningStatus.value = status
    planningSuccess.value = `Status updated to ${status}`
    await loadReadiness()
  } catch (err) {
    planningError.value = err.message || 'Failed to update status'
    await loadReadiness()
  }
}

async function loadPlanningFile(key) {
  try {
    const content = await getPlanningFile(ticketId, key)
    editingContent.value = content?.content || ''
  } catch (err) {
    console.error('Failed to load planning file:', err)
  }
}

async function handlePlanningDraftApplied(payload) {
  editingContent.value = payload.file.content
  planningError.value = null
  planningSuccess.value = `AI planning draft applied as version ${payload.file.version}`
  try {
    const files = await listPlanningFiles(ticketId)
    planningFiles.value = files
    const current = files.find(file => file.key === payload.file.key)
      || files.find(file => file.key === 'planning.md')
      || files[0]
    if (current) {
      planningStatus.value = current.status || planningStatus.value
      if (editingFile.value) {
        editingFile.value = { ...editingFile.value, ...current }
      }
    }
  } catch (err) {
    console.error('Failed to refresh planning files:', err)
  }
  await Promise.all([loadReadiness(), loadPlanningUsage()])
}

async function loadPlanningUsage() {
  planningUsageLoading.value = true
  planningUsageError.value = null
  try {
    planningUsage.value = await getTicketPlanningUsage(ticketId)
  } catch (err) {
    console.error('Failed to load planning usage:', err)
    planningUsageError.value = err.message || 'Failed to load usage data'
  } finally {
    planningUsageLoading.value = false
  }
}

async function loadFileUsage(fileKey) {
  if (fileUsageData.value[fileKey]) return
  
  fileUsageLoading.value[fileKey] = true
  fileUsageError.value[fileKey] = null
  
  try {
    fileUsageData.value[fileKey] = await getPlanningFileUsage(ticketId, fileKey)
  } catch (err) {
    console.error('Failed to load file usage for', fileKey, ':', err)
    fileUsageError.value[fileKey] = err.message || 'Failed to load usage data'
  } finally {
    fileUsageLoading.value[fileKey] = false
  }
}

function toggleFileUsage(fileKey) {
  if (expandedFiles.value[fileKey]) {
    expandedFiles.value[fileKey] = false
  } else {
    expandedFiles.value[fileKey] = true
    loadFileUsage(fileKey)
  }
}

async function handleShowTemplateSelect() {
  try {
    customTemplates.value = await listTemplates(ticket.value.projectId)
  } catch (err) {
    console.error('Failed to load custom templates:', err)
    customTemplates.value = []
  }
  showTemplateSelect.value = true
}

function canMergeTicket() {
  return Boolean(authStore.hasPermission && authStore.hasPermission('TICKET_STATUS_CHANGE'))
}

async function refreshAfterMerge(result) {
  notice.value = null
  if (result?.alreadyMerged && result?.externalMerge) {
    mergeNotice.value = 'This was merged externally.'
  }
  try {
    ticket.value = await fetchTicket(ticketId)
    if (ticket.value?.externalMerge) mergeNotice.value = 'This was merged externally.'
    comments.value = await fetchComments(ticketId)
    await loadReadiness()
    ciRefreshKey.value += 1
  } catch (err) {
    console.error('Failed to refresh ticket after merge:', err)
  }
}
</script>

<template>
  <div class="ticket-detail">
    <div class="header-actions">
      <button @click="router.back()" class="back-btn">← Back</button>
      <div class="action-buttons">
        <button v-if="canUpdate()" @click="showEditModal = true" class="btn-edit">Edit Ticket</button>
        <span
          v-if="canDelete() && ticket?.archivedAt"
          class="archive-ticket-action"
        >
          <button
            @click="handleRestore"
            class="btn-restore"
            :disabled="restoring"
          >{{ restoring ? 'Restoring...' : 'Restore Ticket' }}</button>
        </span>
        <span
          v-else-if="canDelete() && ticket?.status === 'done'"
          class="archive-ticket-action"
        >
          <button
            @click="showArchiveConfirm = true"
            class="btn-archive"
          >Archive Ticket</button>
        </span>
        <span
          v-else-if="canDelete()"
          class="delete-ticket-action"
          :title="ticket?.status === 'in_progress' ? 'Move this ticket to Backlog before deleting it' : ''"
        >
          <button
            @click="showDeleteConfirm = true"
            class="btn-delete"
            :disabled="ticket?.status === 'in_progress'"
          >Delete Ticket</button>
        </span>
      </div>
    </div>

    <p v-if="ticket?.status === 'in_progress' && canDelete()" class="delete-hint">
      Move this ticket to Backlog before deleting it.
    </p>
    <div v-if="deleteError" class="error-banner">{{ deleteError }}</div>

    <h1>Ticket #{{ ticketId }}</h1>

    <div v-if="loading" class="loading">Loading...</div>

    <div v-else-if="error && !ticket" class="error">
      <p>{{ error }}</p>
      <button @click="router.back()">Go Back</button>
    </div>

    <div v-else>
      <div v-if="error" class="error-banner" role="alert">{{ error }}</div>
      <div v-if="notice" class="success" role="status">{{ notice }}</div>

      <div class="ticket-header">
        <span class="badge status" :class="ticket?.status">{{ ticket?.status }}</span>
        <span class="title">{{ ticket?.title }}</span>
        <span v-if="ticket?.archivedAt" class="badge archived-badge">archived</span>
      </div>

      <div v-if="ticket?.archivedAt" class="archived-banner" role="status">
        Archived on {{ new Date(ticket.archivedAt).toLocaleString() }}.
        Restore this ticket to return it to the board.
      </div>

      <div class="meta">
        <span>Priority: <strong>{{ ticket?.priority || 'medium' }}</strong></span>
        <span v-if="ticket?.assigneeName">Assignee: <strong>{{ ticket.assigneeName }}</strong></span>
      </div>

      <div v-if="ticket?.description" class="description">
        <h3>Description</h3>
        <p>{{ ticket.description }}</p>
      </div>

      <TicketQuestionCard v-if="ticket && !ticket.archivedAt" :ticket-id="ticketId" />

      <ReadinessPanel
        v-if="readiness && !ticket?.archivedAt"
        :ticket-id="ticketId"
        :readiness="readiness"
        :can-approve="canApproveReadiness()"
        :can-override="canOverrideReadiness()"
        :can-edit="Boolean(readiness?.canEditCriteria) && canUpdate()"
        @refresh="loadReadiness"
      />

      <TicketAutonomyPanel
        v-if="ticket && !ticket.archivedAt"
        :ticket-id="ticketId"
        :can-veto="canVetoAutonomy()"
        :can-evaluate="canVetoAutonomy()"
      />

      <TraceabilityPanel v-if="ticket" :ticket-id="ticketId" />

      <WorkOperationsPanel
        v-if="ticket && !ticket?.archivedAt && canViewWork()"
        id="work-operations"
        :ticket-id="ticketId"
        :project-id="String(route.params.id || ticket?.projectId || '')"
        :can-approve="canApproveWork()"
      />

      <TicketCiPanel
        v-if="ticket"
        :ticket-id="ticketId"
        :has-review="Boolean(ticket?.pr_url || ticket?.prUrl)"
        :refresh-key="ciRefreshKey"
      />

      <QaVerificationPanel
        v-if="ticket"
        :ticket-id="ticketId"
        :can-rerun="canUpdate() && ticket?.status === 'review' && Boolean(ticket?.pr_url || ticket?.prUrl)"
      />

      <p v-if="mergeNotice" class="merge-external-notice" role="status">
        {{ mergeNotice }}
      </p>

      <TicketMergeAction
        v-if="ticket && !ticket.archivedAt"
        :ticket-id="ticketId"
        :status="ticket.status"
        :phase="ticket.phase"
        :reviewed-sha="ticket.reviewedSha"
        :can-merge="canMergeTicket()"
        @merged="refreshAfterMerge"
      />

      <div v-if="ticket?.ready === false && ticket.blockedBy?.length" class="dependency-block">
        <h3>Blocked by dependencies</h3>
        <ul>
          <li v-for="(blocker, index) in ticket.blockedBy" :key="blocker.id || blocker.reason + index">
            <router-link
              v-if="blocker.id"
              :to="`/projects/${route.params.id}/tickets/${blocker.id}`"
            >
              {{ blocker.title || `#${blocker.id}` }}
            </router-link>
            <span v-else>Unreadable dependency field</span>
            <span class="dependency-reason">
              {{ blocker.reason }}<template v-if="blocker.status"> · {{ blocker.status }}</template>
            </span>
          </li>
        </ul>
        <p>This ticket cannot start until these dependencies are done.</p>
      </div>

      <div v-if="!ticket?.archivedAt" class="actions">
        <h3>Status Transitions</h3>
        <button v-if="canUpdate()" @click="changeStatus('backlog')" :disabled="ticket?.status === 'backlog'">Move to Backlog</button>
        <button v-if="canUpdate() && ticket?.status === 'backlog'" @click="changeStatus('in_progress')">Start Work</button>
        <button v-if="canUpdate() && ticket?.status === 'in_progress'" @click="changeStatus('review')">Submit Review</button>
        <button v-if="canUpdate() && ticket?.status === 'review' && !hasPendingApproval" @click="requestApproval">Request Approval to Done</button>
        <button v-if="canUpdate() && ticket?.status === 'review'" @click="changeStatus('done')" :disabled="hasPendingApproval">Mark as Done</button>
      </div>

      <div class="phase-flow-link">
        <router-link :to="{ name: 'PhaseFlow', params: { id: route.params.id, ticketId: ticketId } }" class="btn-phase-flow">
          View Phase Flow
        </router-link>
      </div>

      <div v-if="hasPendingApproval" class="approval-status">
        <div class="approval-badge pending">
          ⏳ Awaiting Approval
        </div>
        <p v-if="authStore.user.value?.role === 'user'">
          Your work has been submitted for review. You'll be notified once approved.
        </p>
      </div>

      <div class="attachments">
        <h3>Attachments</h3>
        <div v-if="uploadError" class="error">{{ uploadError }}</div>
        <div v-if="canUpdate()" class="upload-area">
          <input type="file" id="file-upload" @change="handleFileUpload" :disabled="uploading" />
          <label for="file-upload" class="btn-upload" :class="{ uploading }">
            {{ uploading ? 'Uploading...' : 'Upload File' }}
          </label>
        </div>
        <div v-if="attachments.length === 0 && !uploadError" class="empty">No attachments yet</div>
        <div v-for="attachment in attachments" :key="attachment.id" class="attachment-item">
          <div class="attachment-info">
            <span class="attachment-name">{{ attachment.filename }}</span>
            <span class="attachment-meta">{{ formatFileSize(attachment.size_bytes) }} · {{ new Date(attachment.created_at).toLocaleDateString() }}</span>
          </div>
          <div class="attachment-actions">
            <button @click="downloadAttachment(attachment)" class="btn-download">Download</button>
            <button v-if="canUpdate()" @click="handleDeleteAttachment(attachment.id)" class="btn-delete-attachment">Delete</button>
          </div>
        </div>
      </div>

      <div class="comments">
        <h3>Comments</h3>
        <div v-for="comment in comments" :key="comment.id" class="comment">
          <div class="comment-header">
            <span class="comment-user">{{ comment.user_email || 'Unknown' }}</span>
            <span class="comment-time">{{ new Date(comment.created_at).toLocaleString() }}</span>
          </div>
          <div class="comment-text">{{ comment.content }}</div>
        </div>
        <div v-if="canUpdate()" class="comment-input">
          <input v-model="newComment" placeholder="Add a comment..." @keyup.enter="addCommentText" />
          <button @click="addCommentText">Add</button>
        </div>
      </div>

      <div class="planning">
        <div class="planning-header">
          <h3>Ticket Planning</h3>
          <button v-if="!editingFile && canUpdate()" @click="handleShowTemplateSelect" class="btn-primary">Apply Template</button>
        </div>

        <div v-if="planningLoading" class="loading">Loading...</div>
        <div v-else>
          <div v-if="planningError" class="error">{{ planningError }}</div>
          <div v-if="planningSuccess" class="success">{{ planningSuccess }}</div>

          <div v-if="!editingFile && planningFiles.length === 0 && canUpdate()" class="empty">
            <p>No planning files yet. Apply a template to get started.</p>
          </div>

          <div v-if="!editingFile && planningFiles.length > 0" class="planning-list">
            <div v-for="file in planningFiles" :key="file.key" class="planning-file">
              <div class="file-info">
                <span class="file-name">{{ file.key }}</span>
                <span v-if="file.last_cost_usd > 0" class="file-cost">
                  ${{ file.last_cost_usd.toFixed(4) }}
                </span>
              </div>
              <VButton
                v-if="!ticket?.archivedAt"
                variant="secondary"
                size="small"
                @click="editingFile = file; editingContent = ''; loadPlanningFile(file.key)"
              >Edit</VButton>
            </div>
          </div>

          <div v-if="!editingFile && planningUsage" class="usage-breakdown">
            <h4>AI Usage Breakdown</h4>
            <div v-if="planningUsageLoading" class="loading">Loading usage...</div>
            <div v-else-if="planningUsageError" class="error">{{ planningUsageError }}</div>
            <div v-else-if="Object.keys(planningUsage.byStage).length === 0" class="empty">
              <p>No AI usage recorded for this ticket yet.</p>
            </div>
            <div v-else>
              <div class="usage-summary">
                <span class="total-cost">Total: ${{ planningUsage.totalCost.toFixed(4) }}</span>
                <span class="total-tokens">{{ planningUsage.totalTokensIn.toLocaleString() }} in / {{ planningUsage.totalTokensOut.toLocaleString() }} out</span>
              </div>
              <table class="usage-table">
                <thead>
                  <tr>
                    <th>Stage</th>
                    <th>Tokens In</th>
                    <th>Tokens Out</th>
                    <th>Cost</th>
                    <th>Calls</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(stage, name) in planningUsage.byStage" :key="name">
                    <td>{{ name }}</td>
                    <td>{{ stage.tokensIn.toLocaleString() }}</td>
                    <td>{{ stage.tokensOut.toLocaleString() }}</td>
                    <td>${{ stage.costUsd.toFixed(4) }}</td>
                    <td>{{ stage.callCount }}</td>
                  </tr>
                </tbody>
              </table>

              <div v-if="planningUsage.byFile && planningUsage.byFile.length > 0" class="file-usage-section">
                <h5>Planning Files</h5>
                <div v-for="file in planningUsage.byFile" :key="file.fileKey" class="file-usage-item">
                  <button @click="toggleFileUsage(file.fileKey)" class="file-usage-toggle">
                    <span class="file-name">{{ file.fileKey }}</span>
                    <span class="file-stats">
                      ${{ file.costUsd.toFixed(4) }} · {{ file.tokensIn.toLocaleString() }} in / {{ file.tokensOut.toLocaleString() }} out
                    </span>
                    <span class="file-arrow">{{ expandedFiles[file.fileKey] ? '▼' : '▶' }}</span>
                  </button>
                  <div v-if="expandedFiles[file.fileKey] && fileUsageLoading[file.fileKey]" class="file-usage-loading">
                    Loading history...
                  </div>
                  <div v-else-if="expandedFiles[file.fileKey] && fileUsageError[file.fileKey]" class="file-usage-error">
                    {{ fileUsageError[file.fileKey] }}
                  </div>
                  <div v-else-if="expandedFiles[file.fileKey] && fileUsageData[file.fileKey]" class="file-usage-history">
                    <table class="usage-table">
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Provider</th>
                          <th>Model</th>
                          <th>Stage</th>
                          <th>Tokens In</th>
                          <th>Tokens Out</th>
                          <th>Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="entry in fileUsageData[file.fileKey].history" :key="entry.at">
                          <td>{{ new Date(entry.at).toLocaleString() }}</td>
                          <td>{{ entry.providerType || 'N/A' }}</td>
                          <td>{{ entry.model || 'N/A' }}</td>
                          <td>{{ entry.planningStage || 'N/A' }}</td>
                          <td>{{ entry.tokensIn?.toLocaleString() || '0' }}</td>
                          <td>{{ entry.tokensOut?.toLocaleString() || '0' }}</td>
                          <td>${{ (entry.costUsd || 0).toFixed(4) }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-if="editingFile && !ticket?.archivedAt" class="planning-editor">
            <div class="editor-header">
              <h4>{{ editingFile.key }}</h4>
              <div class="editor-actions">
                <select
                  v-if="canUpdate()"
                  v-model="planningStatus"
                  :disabled="readiness?.planApproved"
                  @change="handleUpdateStatus"
                  class="status-select"
                >
                  <option value="not_started">Not started</option>
                  <option value="template_selected">Template selected</option>
                  <option value="in_progress">In progress</option>
                </select>
                <span v-if="readiness?.planApproved" class="planning-approved-note">
                  Completed is set by Approve plan. Use Replan to reopen.
                </span>
                <button @click="handleSaveFile" :disabled="savingFile" class="btn-submit">
                  {{ savingFile ? 'Saving...' : 'Save' }}
                </button>
                <button @click="editingFile = null; editingContent = ''" class="btn-cancel">Cancel</button>
              </div>
            </div>
            <textarea v-model="editingContent" rows="20" class="editor-textarea" placeholder="Enter planning content..."></textarea>
            <PlanningDraftPanel
              v-if="ticketId && editingFile"
              :ticket-id="ticketId"
              :file-key="editingFile.key"
              @applied="handlePlanningDraftApplied"
            />
          </div>
        </div>

        <div v-if="showTemplateSelect" class="template-modal">
          <div class="modal-overlay" @click.self="showTemplateSelect = false">
            <div class="modal">
              <h2>Apply Template</h2>
              <div v-if="modalError" class="modal-error">{{ modalError }}</div>
              <div class="template-options">
                <button
                  v-for="template in ['architecture', 'technical', 'simple', 'specification']"
                  :key="template"
                  @click="selectedTemplate = template"
                  :class="['template-option', { selected: selectedTemplate === template }]"
                >
                  <h4>{{ template.charAt(0).toUpperCase() + template.slice(1) }}</h4>
                  <p v-if="template === 'architecture'">Detailed architecture planning with system design sections</p>
                  <p v-else-if="template === 'technical'">Technical implementation plan with steps and tasks</p>
                  <p v-else-if="template === 'simple'">Simple task breakdown with checkboxes</p>
                  <p v-else>Execution-time spec; code and tests are authoritative after execution</p>
                </button>
                <div v-if="customTemplates.length > 0" class="template-separator">
                  <span>Custom Templates</span>
                </div>
                <button
                  v-for="template in customTemplates"
                  :key="template.id"
                  @click="selectedTemplate = template.name"
                  :class="['template-option', 'custom-template', { selected: selectedTemplate === template.name }]"
                >
                  <h4>{{ template.name }}</h4>
                  <p v-if="template.description">{{ template.description }}</p>
                  <p v-else>Custom template ({{ template.file_definitions_count || 0 }} files)</p>
                </button>
              </div>
              <div class="modal-actions">
                <button @click="showTemplateSelect = false" class="btn-cancel">Cancel</button>
                <button @click="handleApplyTemplate" :disabled="!selectedTemplate || applyingTemplate" class="btn-primary">
                  {{ applyingTemplate ? 'Applying...' : 'Apply' }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <TicketEditModal
      v-if="showEditModal && ticket"
      :ticket="ticket"
      :project-id="route.params.id"
      @close="closeEditModal"
      @saved="handleEditSaved"
    />

    <div v-if="showDeleteConfirm" class="modal-overlay" @click.self="showDeleteConfirm = false">
      <div class="modal delete-confirm">
        <h2>Confirm Delete</h2>
        <p>Are you sure you want to delete <strong>{{ ticket?.title }}</strong>?</p>
        <p class="warning">This action cannot be undone.</p>
        <div class="modal-actions">
          <button @click="showDeleteConfirm = false" class="btn-cancel">Cancel</button>
          <button @click="handleDelete" class="btn-submit btn-danger" :disabled="deleting">
            {{ deleting ? 'Deleting...' : 'Delete' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="showArchiveConfirm" class="modal-overlay" @click.self="showArchiveConfirm = false">
      <div class="modal archive-confirm">
        <h2>Archive Ticket</h2>
        <p>
          Archive <strong>{{ ticket?.title }}</strong>? It will be hidden from the
          active board and can be restored later.
        </p>
        <div class="modal-actions">
          <button @click="showArchiveConfirm = false" class="btn-cancel">Cancel</button>
          <button @click="handleArchive" class="btn-submit" :disabled="archiving">
            {{ archiving ? 'Archiving...' : 'Archive' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ticket-detail {
  max-width: 1200px;
  margin: 20px auto;
  padding: 0 20px;
}

.header-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

.back-btn {
  padding: 8px 16px;
  background: #6b7280;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.action-buttons {
  display: flex;
  gap: 10px;
}

.delete-ticket-action,
.archive-ticket-action {
  display: inline-flex;
}

.archived-badge {
  background: #e5e7eb;
  color: #374151;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.archived-banner {
  margin: 0 0 16px;
  padding: 10px 14px;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  background: #f3f4f6;
  color: #374151;
  font-size: 13px;
}

.btn-archive {
  padding: 8px 16px;
  background: #f59e0b;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.btn-archive:hover {
  background: #d97706;
}

.btn-restore {
  padding: 8px 16px;
  background: #10b981;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.btn-restore:hover:not(:disabled) {
  background: #059669;
}

.btn-restore:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}

.delete-hint {
  margin: -8px 0 12px;
  font-size: 12px;
  color: #6b7280;
}

.error-banner {
  margin-bottom: 16px;
  padding: 10px 14px;
  border: 1px solid #fecaca;
  border-radius: 8px;
  background: #fef2f2;
  color: #991b1b;
  font-size: 13px;
}

.btn-edit {
  padding: 8px 16px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.btn-delete {
  padding: 8px 16px;
  background: #ef4444;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.btn-delete:disabled {
  background: #fca5a5;
  cursor: not-allowed;
}

h1 {
  margin-bottom: 20px;
}

.ticket-header {
  display: flex;
  align-items: center;
  gap: 15px;
  margin-bottom: 20px;
}

.badge {
  display: inline-block;
  padding: 5px 12px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: bold;
  background: #e0e0e0;
}

.ticket-header .status.backlog { background: #f59e0b; color: white; }
.ticket-header .status.in_progress { background: #3b82f6; color: white; }
.ticket-header .status.review { background: #8b5cf6; color: white; }
.ticket-header .status.done { background: #10b981; color: white; }

.ticket-header .title {
  font-size: 28px;
  margin: 0;
}

.meta {
  display: flex;
  gap: 20px;
  margin-bottom: 20px;
  color: #666;
}

.description h3 {
  margin-bottom: 10px;
  color: #333;
}

.description p {
  line-height: 1.6;
  white-space: pre-wrap;
}

.dependency-block {
  margin: 20px 0;
  padding: 14px 16px;
  border: 1px solid #fecaca;
  border-radius: 8px;
  background: #fef2f2;
}

.dependency-block h3 {
  margin: 0 0 8px;
  color: #991b1b;
}

.dependency-block ul {
  margin: 0 0 8px;
  padding-left: 20px;
}

.dependency-block li {
  margin: 4px 0;
}

.dependency-block p {
  margin: 0;
  color: #7f1d1d;
}

.dependency-reason {
  margin-left: 8px;
  color: #6b7280;
  font-size: 12px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 20px 0;
}

.actions h3 {
  width: 100%;
  margin-bottom: 10px;
  color: #374151;
}

.actions button {
  padding: 10px 20px;
  border: none;
  border-radius: 6px;
  background: #3b82f6;
  color: white;
  cursor: pointer;
  font-size: 14px;
}

.actions button:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}

.attachments {
  margin-top: 30px;
  border-top: 1px solid #e5e7eb;
  padding-top: 20px;
}

.upload-area {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 15px;
}

.upload-area input[type="file"] {
  display: none;
}

.btn-upload {
  padding: 8px 16px;
  background: #10b981;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-upload:hover:not(.uploading) {
  background: #059669;
}

.btn-upload.uploading {
  background: #9ca3af;
  cursor: not-allowed;
}

.empty {
  color: #9ca3af;
  font-size: 14px;
  margin: 10px 0;
}

.attachment-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 15px;
  background: #f9fafb;
  border-radius: 8px;
  margin-bottom: 8px;
}

.attachment-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.attachment-name {
  font-weight: 500;
  color: #374151;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attachment-meta {
  font-size: 12px;
  color: #9ca3af;
}

.attachment-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  margin-left: 16px;
}

.btn-download {
  padding: 6px 12px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}

.btn-download:hover {
  background: #2563eb;
}

.btn-delete-attachment {
  padding: 6px 12px;
  background: #ef4444;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}

.btn-delete-attachment:hover {
  background: #dc2626;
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

.modal-error {
  padding: 12px 16px;
  background: #fee2e2;
  color: #991b1b;
  border-radius: 6px;
  margin-bottom: 16px;
  font-size: 14px;
}

.comments {
  margin-top: 40px;
  border-top: 1px solid #e5e7eb;
  padding-top: 20px;
}

.comment {
  margin-bottom: 20px;
  padding: 15px;
  background: #f9fafb;
  border-radius: 8px;
}

.comment-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 10px;
  font-size: 13px;
  color: #6b7280;
}

.comment-user {
  font-weight: bold;
  color: #374151;
}

.comment-text {
  color: #374151;
  line-height: 1.5;
  white-space: pre-wrap;
}

.comment-input {
  display: flex;
  gap: 10px;
  margin-top: 10px;
}

.comment-input input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
}

.comment-input button {
  padding: 8px 16px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.loading, .error {
  padding: 40px;
  text-align: center;
}

.error {
  color: #ef4444;
}

.success {
  margin-bottom: 12px;
  padding: 10px 14px;
  border: 1px solid #a7f3d0;
  border-radius: 8px;
  background: #ecfdf5;
  color: #065f46;
  font-size: 13px;
}

.approval-status {
  margin: 20px 0;
  padding: 16px;
  background: #fef3c7;
  border-radius: 8px;
  border: 1px solid #f59e0b;
}

.approval-badge {
  display: inline-block;
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
}

.approval-badge.pending {
  background: #f59e0b;
  color: white;
}

.approval-status p {
  margin: 0;
  color: #92400e;
  font-size: 14px;
}

.error button {
  margin-top: 12px;
  padding: 8px 16px;
  background: #ef4444;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}

.modal {
  background: white;
  border-radius: 12px;
  padding: 28px;
  width: 480px;
  max-width: 90vw;
}

.delete-confirm {
  text-align: center;
}

.delete-confirm h2 {
  margin-bottom: 16px;
  color: #ef4444;
}

.warning {
  color: #ef4444;
  font-size: 13px;
  margin: 12px 0;
}

.modal-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
  margin-top: 20px;
}

.btn-cancel {
  padding: 10px 20px;
  background: white;
  color: #6b7280;
  border: 1px solid #d1d5db;
}

.btn-cancel:hover {
  background: #f9fafb;
}

.btn-submit {
  padding: 10px 20px;
  background: #3b82f6;
  color: white;
}

.btn-submit:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}

.btn-danger {
  background: #ef4444;
}

.btn-danger:hover:not(:disabled) {
  background: #dc2626;
}

.planning {
  margin-top: 40px;
  border-top: 1px solid #e5e7eb;
  padding-top: 20px;
}

.planning-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.planning-list {
  display: grid;
  gap: 8px;
  margin-bottom: 16px;
}

.planning-file {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background: #f9fafb;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
}

.planning-file.active {
  border-color: #3b82f6;
  background: #eff6ff;
}

.file-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.file-name {
  font-weight: 500;
  color: #374151;
  font-family: monospace;
}

.file-status {
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
}

.file-status.draft {
  background: #fef3c7;
  color: #92400e;
}

.file-status.review {
  background: #dbeafe;
  color: #1e40af;
}

.file-status.approved {
  background: #d1fae5;
  color: #065f46;
}

.file-cost {
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 600;
  background: #fef3c7;
  color: #92400e;
  font-family: monospace;
}

.usage-breakdown {
  margin-top: 20px;
  padding: 16px;
  background: #f0f9ff;
  border-radius: 8px;
  border: 1px solid #bae6fd;
}

.usage-breakdown h4 {
  margin: 0 0 12px 0;
  color: #0c4a6e;
  font-size: 14px;
}

.usage-summary {
  display: flex;
  gap: 16px;
  margin-bottom: 12px;
  font-size: 13px;
}

.total-cost {
  font-weight: 700;
  color: #059669;
}

.total-tokens {
  color: #6b7280;
  font-family: monospace;
}

.usage-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.usage-table th {
  text-align: left;
  padding: 8px;
  border-bottom: 2px solid #bae6fd;
  color: #0c4a6e;
  font-weight: 600;
}

.usage-table td {
  padding: 8px;
  border-bottom: 1px solid #e5e7eb;
  font-family: monospace;
}

.usage-table tbody tr:hover {
  background: #e0f2fe;
}

.file-usage-section {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid #e5e7eb;
}

.file-usage-section h5 {
  margin: 0 0 12px 0;
  color: #374151;
  font-size: 13px;
  font-weight: 600;
}

.file-usage-item {
  margin-bottom: 8px;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  overflow: hidden;
}

.file-usage-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background: #f9fafb;
  border: none;
  cursor: pointer;
  text-align: left;
  font-size: 13px;
  transition: background 0.2s;
}

.file-usage-toggle:hover {
  background: #f3f4f6;
}

.file-name {
  flex: 1;
  font-family: monospace;
  color: #1f2937;
  font-weight: 500;
}

.file-stats {
  color: #6b7280;
  font-size: 12px;
  font-family: monospace;
}

.file-arrow {
  color: #9ca3af;
  font-size: 12px;
}

.file-usage-loading,
.file-usage-error {
  padding: 12px;
  font-size: 13px;
  color: #6b7280;
}

.file-usage-error {
  color: #dc2626;
}

.file-usage-history {
  padding: 0;
  background: #fff;
}

.file-usage-history .usage-table {
  margin: 0;
  border: none;
}

.planning-editor {
  background: #f9fafb;
  padding: 16px;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
}

.editor-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  flex-wrap: wrap;
  gap: 12px;
}

.editor-header h4 {
  margin: 0;
  color: #374151;
  font-family: monospace;
}

.editor-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.status-select {
  padding: 6px 10px;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  font-size: 13px;
  background: white;
}

.editor-textarea {
  width: 100%;
  padding: 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  font-family: monospace;
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
  min-height: 300px;
}

.template-modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
}

.template-modal .modal-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0,0,0,0.5);
}

.template-modal .modal {
  position: relative;
  background: white;
  border-radius: 12px;
  padding: 28px;
  width: 600px;
  max-width: 90vw;
  max-height: 90vh;
  overflow-y: auto;
}

.template-options {
  display: grid;
  gap: 12px;
  margin: 20px 0;
}

.template-option {
  padding: 16px;
  border: 2px solid #e5e7eb;
  border-radius: 8px;
  background: white;
  cursor: pointer;
  text-align: left;
  transition: all 0.2s;
}

.template-option:hover {
  border-color: #3b82f6;
  background: #f9fafb;
}

.template-option.selected {
  border-color: #3b82f6;
  background: #eff6ff;
}

.template-option h4 {
  margin: 0 0 8px;
  color: #1f2937;
}

.template-option p {
  margin: 0;
  color: #6b7280;
  font-size: 13px;
}

.template-separator {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 16px 0;
}

.template-separator::before,
.template-separator::after {
  content: '';
  flex: 1;
  height: 1px;
  background: #e5e7eb;
}

.template-separator span {
  font-size: 12px;
  font-weight: 600;
  color: #9ca3af;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.custom-template {
  border-color: #a78bfa;
}

.custom-template:hover {
  border-color: #8b5cf6;
  background: #f5f3ff;
}

.custom-template.selected {
  border-color: #8b5cf6;
  background: #ede9fe;
}

.phase-flow-link {
  margin-top: 16px;
}

.btn-phase-flow {
  display: inline-block;
  padding: 8px 16px;
  background: #8b5cf6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  text-decoration: none;
}

.btn-phase-flow:hover {
  background: #7c3aed;
}
.merge-external-notice {
  margin: 1rem 0 0;
  padding: 0.65rem 0.9rem;
  border-radius: 6px;
  background: #fff7e6;
  border: 1px solid #f0c36d;
  color: #7a4a00;
}
</style>
