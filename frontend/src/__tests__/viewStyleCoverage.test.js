import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

function viewSource(name) {
  return readFileSync(resolve(__dirname, '../views', name), 'utf8')
}

describe('view style coverage for previously unstyled classes', () => {
  it('ErrorPage delegates its primary action to the styled VButton', () => {
    const source = viewSource('ErrorPage.vue')
    expect(source).toContain("import VButton from '@/components/VButton.vue'")
    expect(source).toContain('<VButton')
    expect(source).not.toContain('class="btn-primary"')
  })

  it('TerminalView styles the compact Close button class', () => {
    expect(viewSource('TerminalView.vue')).toMatch(/\.btn-sm\s*\{/u)
  })

  it('TicketBoard styles the ticket content wrapper', () => {
    expect(viewSource('TicketBoard.vue')).toMatch(/\.ticket-content\s*\{/u)
  })

  it('TicketDetail defines the badge base class used by the status chip', () => {
    const source = viewSource('TicketDetail.vue')
    expect(source).toMatch(/\.badge\s*\{/u)
    expect(source).toContain('class="badge status"')
  })
})
