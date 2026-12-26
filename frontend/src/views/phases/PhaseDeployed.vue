<script setup>
import { computed } from 'vue'

const props = defineProps({
  phaseData: { type: Object, required: true },
  ticketId: { type: String, required: true },
  projectId: { type: String, required: true },
})

const emit = defineEmits(['transition', 'back'])

const deployedEntry = computed(() => {
  const history = Array.isArray(props.phaseData?.history) ? props.phaseData.history : []
  return [...history].reverse().find(row => row.to_phase === 'deployed') || null
})

const recordedAt = computed(() => {
  if (!deployedEntry.value?.created_at) return 'Not recorded'
  return new Date(deployedEntry.value.created_at).toLocaleString()
})
</script>

<template>
  <div class="phase-deployed">
    <h2>Deployed</h2>
    <div class="status-badge deployed">
      &#128640; Deployed
    </div>

    <p class="phase-description">
      This ticket is marked as deployed. Deployment execution is managed
      manually outside this application.
    </p>

    <div class="deployment-info">
      <h3>Deployment Record</h3>
      <table class="info-table">
        <tbody>
          <tr>
            <td class="info-label">Phase entered:</td>
            <td class="info-value">{{ recordedAt }}</td>
          </tr>
          <tr>
            <td class="info-label">Recorded by:</td>
            <td class="info-value">{{ deployedEntry?.actor_type || 'Not recorded' }}</td>
          </tr>
          <tr>
            <td class="info-label">Deployment details:</td>
            <td class="info-value">Managed by your external deployment pipeline</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="form-actions">
      <button @click="emit('back')" class="btn-secondary">Back to Board</button>
    </div>
  </div>
</template>

<style scoped>
.phase-deployed {
  max-width: 600px;
}

.phase-deployed h2 {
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
  background: #dbeafe;
  color: #1e40af;
}

.phase-description {
  color: #6b7280;
  margin-bottom: 24px;
}

.deployment-info {
  padding: 16px;
  background: #f9fafb;
  border-radius: 8px;
  margin-bottom: 24px;
}

.deployment-info h3 {
  margin: 0 0 12px;
  font-size: 16px;
  color: #374151;
}

.info-table {
  width: 100%;
  border-collapse: collapse;
}

.info-table td {
  padding: 8px 0;
  border-bottom: 1px solid #e5e7eb;
}

.info-table tr:last-child td {
  border-bottom: none;
}

.info-label {
  font-weight: 500;
  color: #6b7280;
  width: 40%;
}

.info-value {
  color: #374151;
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
</style>
