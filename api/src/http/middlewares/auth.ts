import { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { CurrentUser, Role } from '../../domain/ticket'

// Requisição que já passou pelo requireAuth.
export type AuthenticatedRequest = Request & { user: CurrentUser }

const secret = process.env.JWT_SECRET || 'dev-secret'

export function signToken(user: { id: string; role: string }) {
  return jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '8h' })
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'unauthorized', message: 'Token ausente' })
  }
  try {
    const payload = jwt.verify(header.slice(7), secret) as { sub: string; role: Role }
    ;(req as AuthenticatedRequest).user = { id: payload.sub, role: payload.role }
    next()
  } catch {
    return res.status(401).json({ error: 'unauthorized', message: 'Token inválido' })
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as Partial<AuthenticatedRequest>).user
    if (!user || !roles.includes(user.role)) {
      return res.status(403).json({ error: 'forbidden', message: 'Sem permissão' })
    }
    next()
  }
}
