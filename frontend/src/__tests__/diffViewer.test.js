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
    expect(wrapper.find('.diff-content').text()).toContain('new')
    expect(wrapper.find('.diff-content').text()).toContain('old')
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
