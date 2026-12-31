import { NextFunction, Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import { DomainError, DomainErrorCode } from '../domain/errors'
import { errorHandler } from './errors'

const cases: [DomainErrorCode, number][] = [
  ['validation_error', 422],
  ['forbidden', 403],
  ['not_found', 404],
  ['invalid_transition', 409],
  ['file_too_large', 413],
  ['unsupported_type', 415],
]

describe('errorHandler', () => {
  it.each(cases)('responde o erro de domínio %s com status %i', (code, status) => {
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
    const next: NextFunction = vi.fn()
    errorHandler(new DomainError(code, 'Mensagem do erro'), {} as Request, res as unknown as Response, next)
    expect(res.status).toHaveBeenCalledWith(status)
    expect(res.json).toHaveBeenCalledWith({ error: code, message: 'Mensagem do erro' })
    expect(next).not.toHaveBeenCalled()
  })
})
