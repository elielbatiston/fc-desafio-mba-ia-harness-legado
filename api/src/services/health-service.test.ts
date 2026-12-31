import { afterEach, describe, expect, it, vi } from 'vitest'
import { HealthService } from './health-service'

describe('HealthService', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('banco no ar', async () => {
    expect(await new HealthService(async () => {}).isDatabaseUp()).toBe(true)
  })

  it('banco fora: registra o erro e não lança', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const erro = new Error('sem conexão')
    const service = new HealthService(async () => {
      throw erro
    })
    expect(await service.isDatabaseUp()).toBe(false)
    expect(log).toHaveBeenCalledWith('health: banco fora', erro)
  })
})
