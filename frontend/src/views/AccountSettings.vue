<template>
  <main class="account-settings">
    <header class="account-header">
      <h1>Account settings</h1>
      <p class="account-subtitle">
        Manage personal access for automation and scripts.
      </p>
    </header>
    <ApiTokensPanel />
  </main>
</template>

<script setup lang="ts">
import ApiTokensPanel from '@/components/ApiTokensPanel.vue'
</script>

<style scoped>
.account-settings {
  max-width: 1100px;
  margin: 0 auto;
  padding: 1.5rem;
  display: grid;
  gap: 1rem;
}
.account-header h1 { margin: 0 0 0.25rem; font-size: 1.5rem; }
.account-subtitle { margin: 0; color: var(--color-text-muted, #666); }
</style>
