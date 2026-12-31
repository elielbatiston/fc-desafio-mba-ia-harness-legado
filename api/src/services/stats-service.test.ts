import { describe, expect, it } from 'vitest'
import { StatsService } from './stats-service'

describe('StatsService', () => {
  it('soma por grupo e conta o que não foi triado', async () => {
    const service = new StatsService({
      countByStatus: async () => [{ value: 'open', total: 3 }],
      countByCategory: async () => [
        { value: 'billing', total: 2 },
        { value: null, total: 1 },
      ],
      countByPriority: async () => [
        { value: 'urgent', total: 2 },
        { value: null, total: 1 },
      ],
    })
    expect(await service.getSummary()).toEqual({
      byStatus: { open: 3, in_progress: 0, resolved: 0 },
      byCategory: { billing: 2, technical: 0, account: 0, other: 0, untriaged: 1 },
      byPriority: { low: 0, medium: 0, high: 0, urgent: 2, untriaged: 1 },
    })
  })

  it('devolve zeros sem nenhum chamado', async () => {
    const vazio = async () => []
    const service = new StatsService({ countByStatus: vazio, countByCategory: vazio, countByPriority: vazio })
    expect(await service.getSummary()).toEqual({
      byStatus: { open: 0, in_progress: 0, resolved: 0 },
      byCategory: { billing: 0, technical: 0, account: 0, other: 0, untriaged: 0 },
      byPriority: { low: 0, medium: 0, high: 0, urgent: 0, untriaged: 0 },
    })
  })
})
