// Monta os serviços com os repositórios. As rotas importam daqui e nunca tocam no banco (gate G4).
import { attachmentRepository } from './repositories/attachment-repository'
import { pingDatabase } from './repositories/prisma'
import { replyRepository } from './repositories/reply-repository'
import { statsRepository } from './repositories/stats-repository'
import { ticketRepository } from './repositories/ticket-repository'
import { userRepository } from './repositories/user-repository'
import { AttachmentService } from './services/attachment-service'
import { AuthService } from './services/auth-service'
import { HealthService } from './services/health-service'
import { StatsService } from './services/stats-service'
import { TicketService } from './services/ticket-service'

export const authService = new AuthService(userRepository)
export const ticketService = new TicketService(ticketRepository, replyRepository)
export const attachmentService = new AttachmentService(attachmentRepository, ticketService)
export const statsService = new StatsService(statsRepository)
export const healthService = new HealthService(pingDatabase)
