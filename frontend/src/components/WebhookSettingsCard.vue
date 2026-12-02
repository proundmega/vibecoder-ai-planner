<template>
  <section class="webhook-card" data-testid="webhook-card">
    <div class="webhook-header">
      <h2>Webhook</h2>
      <span
        v-if="info && !loading"
        class="webhook-status"
        :class="{ configured: info.configured }"
        data-testid="webhook-status"
      >
        {{ info.configured ? 'Configured' : 'Not configured' }}
      </span>
    </div>

    <p v-if="loading" class="webhook-note">Loading webhook settings…</p>
    <p v-if="error" class="webhook-error" data-testid="webhook-error">{{ error }}</p>

    <template v-if="info">
      <div class="webhook-row">
        <span class="webhook-label">Receiver URL</span>
        <code v-if="info.webhookUrl" class="webhook-value" data-testid="webhook-url">
          {{ info.webhookUrl }}
        </code>
        <span v-else class="webhook-value webhook-muted" data-testid="webhook-url-missing">
          Not configured by this deployment
        </span>
      </div>

      <div v-if="info.configured && createdAtLabel" class="webhook-row">
        <span class="webhook-label">Secret created</span>
        <span class="webhook-value" data-testid="webhook-created">{{ createdAtLabel }}</span>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getWebhookInfo, type GitWebhookInfo } from '@/api/git'

const props = defineProps<{
  projectId: string
  provider: string
  providerLabel: string
}>()

const info = ref<GitWebhookInfo | null>(null)
const loading = ref(false)
const error = ref('')
let requestSeq = 0

const createdAtLabel = computed(() => {
  const raw = info.value?.createdAt
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`
})

function messageFor(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

async function load() {
  const seq = ++requestSeq
  loading.value = true
  error.value = ''
  try {
    const loaded = await getWebhookInfo(props.projectId, props.provider)
    if (seq !== requestSeq) return
    if (!loaded) {
      info.value = null
      error.value = 'Could not load webhook settings'
      return
    }
    info.value = loaded
  } catch (err) {
    if (seq !== requestSeq) return
    info.value = null
    error.value = messageFor(err, 'Could not load webhook settings')
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

watch(
  () => [props.projectId, props.provider],
  () => { void load() },
  { immediate: true },
)
</script>

<style scoped>
.webhook-card {
  margin-top: 1.5rem;
  padding: 1rem 1.25rem;
  border: 1px solid var(--color-border, #ddd);
  border-radius: 8px;
}

.webhook-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.webhook-header h2 { margin: 0; font-size: 1.1rem; }

.webhook-status {
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  background: var(--color-surface-muted, #f2f2f2);
  color: var(--color-text-muted, #666);
  font-size: 0.8rem;
  white-space: nowrap;
}

.webhook-status.configured { background: var(--color-success-bg, #e6f4ea); color: var(--color-success, #1e7b34); }

.webhook-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.75rem;
  margin-top: 0.75rem;
}

.webhook-label { min-width: 7rem; color: var(--color-text-muted, #666); font-size: 0.85rem; }

.webhook-value { word-break: break-all; font-family: var(--font-mono, monospace); font-size: 0.85rem; }

.webhook-muted { color: var(--color-text-muted, #666); font-family: inherit; }

.webhook-error { margin-top: 0.75rem; color: var(--color-danger, #b3261e); font-size: 0.85rem; }
</style>
