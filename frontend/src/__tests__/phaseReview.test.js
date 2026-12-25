import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import PhaseReview from '@/views/phases/PhaseReview.vue'
import { getGithubDiff } from '@/api/review'

vi.mock('@/api/review', () => ({
  getGithubDiff: vi.fn(),
}))

const DIFF_FILE = {
  filename: 'src/widget.js',
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: '@@ -1 +1 @@\n-old\n+new',
}

function mountReview() {
  return mount(PhaseReview, {
    props: { ticketId: 't1', projectId: 'p1', phaseData: {} },
  })
}

describe('PhaseReview diff', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the fetched pull request diff instead of the placeholder', async () => {
    getGithubDiff.mockResolvedValue({ files: [DIFF_FILE], prNumber: 7 })

    const wrapper = mountReview()
    await flushPromises()

    expect(getGithubDiff).toHaveBeenCalledWith('t1')
    expect(wrapper.find('.diff-placeholder').exists()).toBe(false)
    expect(wrapper.find('.file-name').text()).toBe('src/widget.js')
    expect(wrapper.find('.diff-content .d2h-file-wrapper').exists()).toBe(true)
  })

  it('shows an empty state when the diff has no files', async () => {
    getGithubDiff.mockResolvedValue({ files: [], prNumber: 7 })

    const wrapper = mountReview()
    await flushPromises()

    expect(wrapper.text()).toContain('No files to review yet')
    expect(wrapper.find('.diff-placeholder').exists()).toBe(false)
  })

  it('shows a retryable error when the diff cannot be loaded', async () => {
    getGithubDiff.mockRejectedValueOnce(new Error('No PR linked to this ticket'))
    getGithubDiff.mockResolvedValueOnce({ files: [DIFF_FILE], prNumber: 7 })

    const wrapper = mountReview()
    await flushPromises()

    expect(wrapper.find('.diff-error').text()).toContain('Diff unavailable: No PR linked to this ticket')

    await wrapper.find('.btn-retry').trigger('click')
    await flushPromises()

    expect(wrapper.find('.file-name').text()).toBe('src/widget.js')
  })
})
