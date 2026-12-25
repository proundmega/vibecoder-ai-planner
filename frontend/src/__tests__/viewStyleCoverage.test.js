import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse as parseSfc } from '@vue/compiler-sfc'
import postcss from 'postcss'
import { describe, it, expect } from 'vitest'

function viewCss(view) {
  const filename = resolve(__dirname, '../views', view)
  const { descriptor, errors } = parseSfc(readFileSync(filename, 'utf8'), { filename })
  expect(errors).toEqual([])
  return descriptor.styles.map(style => style.content).join('\n')
}

function declarationsFor(view, selector) {
  const declarations = {}
  postcss.parse(viewCss(view)).walkRules(rule => {
    const selectors = rule.selector.split(',').map(value => value.trim())
    if (!selectors.includes(selector)) return
    rule.walkDecls(decl => {
      declarations[decl.prop] = decl.value
    })
  })
  return declarations
}

describe('view style declarations for previously unstyled classes', () => {
  it('TerminalView declares the compact Close button style', () => {
    expect(declarationsFor('TerminalView.vue', '.btn-sm')).toMatchObject({
      padding: '2px 8px',
      'font-size': '0.7rem',
    })
  })

  it('TicketBoard declares a min-width-safe ticket content wrapper', () => {
    expect(declarationsFor('TicketBoard.vue', '.ticket-content')).toMatchObject({
      'min-width': '0',
    })
  })

  it('TicketDetail declares base badge styling for the status chip', () => {
    expect(declarationsFor('TicketDetail.vue', '.badge')).toMatchObject({
      display: 'inline-block',
      padding: '5px 12px',
      'border-radius': '4px',
      'font-size': '12px',
      'font-weight': 'bold',
      background: '#e0e0e0',
    })
  })
})
