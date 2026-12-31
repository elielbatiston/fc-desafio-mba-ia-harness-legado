import { StatsRepository } from '../repositories/stats-repository'

export class StatsService {
  constructor(private stats: StatsRepository) {}

  async getSummary() {
    const [statusCounts, categoryCounts, priorityCounts] = await Promise.all([
      this.stats.countByStatus(),
      this.stats.countByCategory(),
      this.stats.countByPriority(),
    ])

    const byStatus = { open: 0, in_progress: 0, resolved: 0 }
    statusCounts.forEach(({ value, total }) => {
      byStatus[value] = total
    })

    const byCategory = { billing: 0, technical: 0, account: 0, other: 0, untriaged: 0 }
    categoryCounts.forEach(({ value, total }) => {
      byCategory[value || 'untriaged'] = total
    })

    const byPriority = { low: 0, medium: 0, high: 0, urgent: 0, untriaged: 0 }
    priorityCounts.forEach(({ value, total }) => {
      byPriority[value || 'untriaged'] = total
    })

    return { byStatus, byCategory, byPriority }
  }
}
