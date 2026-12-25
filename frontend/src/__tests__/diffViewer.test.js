import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect } from 'vitest'
import DiffViewer from '@/components/DiffViewer.vue'

const PATCH = '@@ -1 +1 @@\n-old line\n+new line'

describe('DiffViewer', () => {
  it('renders parsed diff HTML after mount', async () => {
    const wrapper = mount(DiffViewer, {
      props: {
        files: [{
          filename: 'src/a.js',
          status: 'modified',
          additions: 1,
          deletions: 1,
          patch: PATCH,
        }],
      },
    })
    await flushPromises()

    expect(wrapper.find('.file-name').text()).toBe('src/a.js')
    expect(wrapper.find('.diff-content .d2h-file-wrapper').exists()).toBe(true)
    expect(wrapper.find('.diff-content .d2h-file-side-diff').exists()).toBe(true)
    expect(wrapper.find('.diff-content').text()).toContain('new')
    expect(wrapper.find('.diff-content').text()).toContain('old')
  })

  it('treats removed files as deleted for icons and patch headers', async () => {
    const wrapper = mount(DiffViewer, {
      props: {
        files: [{
          filename: 'src/gone.js',
          status: 'removed',
          additions: 0,
          deletions: 1,
          patch: '@@ -1 +0,0 @@\n-removed line',
        }],
      },
    })
    await flushPromises()

    expect(wrapper.find('.file-icon').text()).toBe('D')
    expect(wrapper.find('.diff-content').text()).toContain('removed line')
  })

  it('maps split/unified controls to diff2html output formats', async () => {
    const wrapper = mount(DiffViewer, {
      props: {
        files: [{
          filename: 'src/a.js',
          status: 'modified',
          additions: 1,
          deletions: 1,
          patch: PATCH,
        }],
      },
    })
    await flushPromises()
    expect(wrapper.find('.diff-content .d2h-file-side-diff').exists()).toBe(true)

    await wrapper.find('input[value="unified"]').setValue()
    await flushPromises()

    expect(wrapper.find('.diff-content .d2h-file-side-diff').exists()).toBe(false)
    expect(wrapper.find('.diff-content .d2h-file-diff').exists()).toBe(true)
  })

  it('re-renders when the files prop changes', async () => {
    const wrapper = mount(DiffViewer, { props: { files: [] } })
    await flushPromises()

    await wrapper.setProps({
      files: [{
        filename: 'src/b.js',
        status: 'added',
        additions: 2,
        deletions: 0,
        patch: '@@ -0,0 +1,2 @@\n+first\n+second',
      }],
    })
    await flushPromises()

    expect(wrapper.find('.file-name').text()).toBe('src/b.js')
    expect(wrapper.find('.diff-content').html()).toContain('first')
  })
})
