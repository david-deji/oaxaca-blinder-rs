<script setup>
// The page: the Meridian analysis screens one under the other. File in, columns, run, results,
// remedy. Nothing else from the app's shell.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDashboardStore } from '@app/stores/dashboard.store'
import { currentLocale } from '@app/utils/locale.js'
import Button from '@app/components/velvet/Button.vue'
import Card from '@app/components/velvet/Card.vue'
import AnalysisDataSourceCard from '@app/components/dashboard/AnalysisDataSourceCard.vue'
import AnalysisConfigCard from '@app/components/dashboard/AnalysisConfigCard.vue'
import KeyMetricsGrid from '@app/components/dashboard/KeyMetricsGrid.vue'
import GapAnalysisResults from '@app/components/dashboard/GapAnalysisResults.vue'
import ExcludedRowsNotice from '@app/components/dashboard/ExcludedRowsNotice.vue'
import OptimizationSimulator from '@app/components/dashboard/OptimizationSimulator.vue'
import { engineProgress, cancelAnalysis } from './shims/engine.js'

const { t, locale } = useI18n()
const store = useDashboardStore()

function switchLanguage() {
  const next = locale.value === 'fr' ? 'en' : 'fr'
  locale.value = next
  currentLocale.value = next
}
const progressPct = computed(() =>
  engineProgress.total ? Math.min(100, (engineProgress.done / engineProgress.total) * 100) : 0,
)
</script>

<template>
  <main class="min-h-screen bg-[var(--color-background)] text-[var(--color-text-main)] font-sans">
    <div class="mx-auto max-w-[1400px] px-4 py-6 lg:px-8 lg:py-8">
      <header class="mb-6 flex items-center justify-between gap-4 border-b border-[var(--color-border)] pb-4">
        <h1 class="font-display text-3xl text-[var(--color-text-main)]">{{ t('statistical_analysis') }}</h1>
        <Button variant="outline" size="sm" @click="switchLanguage">
          {{ locale === 'fr' ? 'English' : 'Français' }}
        </Button>
      </header>

      <div class="page-stack">
        <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <div class="space-y-6">
            <AnalysisDataSourceCard />
          </div>
          <div
            class="relative transition-opacity duration-500"
            :class="store.csvData ? 'opacity-100' : 'opacity-50 pointer-events-none grayscale'"
          >
            <AnalysisConfigCard />
          </div>
        </div>

        <div
          v-if="engineProgress.active"
          class="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3"
          role="status"
          aria-live="polite"
          data-testid="engine-progress"
        >
          <div class="flex items-center justify-between gap-4 text-sm text-[var(--color-text-muted)]">
            <span>{{ engineProgress.label }} {{ engineProgress.total ? engineProgress.done + ' / ' + engineProgress.total : '' }}</span>
            <Button variant="outline" size="sm" data-testid="engine-cancel" @click="cancelAnalysis">
              {{ locale === 'fr' ? 'Annuler' : 'Cancel' }}
            </Button>
          </div>
          <div class="mt-2 h-2 overflow-hidden rounded-full bg-[var(--color-background)]">
            <div class="h-full bg-[var(--color-accent)]" :style="{ width: progressPct + '%' }"></div>
          </div>
        </div>

        <template v-if="store.results || store.decompositionError">
          <KeyMetricsGrid />
          <Card no-padding>
            <GapAnalysisResults />
          </Card>
        </template>

        <template v-if="store.results">
          <ExcludedRowsNotice />
          <OptimizationSimulator />
        </template>
      </div>
    </div>
  </main>
</template>
