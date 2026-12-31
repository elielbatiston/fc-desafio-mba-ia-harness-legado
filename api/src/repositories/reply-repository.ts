import { Reply, User } from '@prisma/client'
import { prisma } from './prisma'

export type ReplyWithAuthor = Reply & { author: Pick<User, 'id' | 'name' | 'role'> }

export interface ReplyRepository {
  create(data: { ticketId: string; authorId: string; body: string }): Promise<ReplyWithAuthor>
}

export class PrismaReplyRepository implements ReplyRepository {
  create(data: { ticketId: string; authorId: string; body: string }) {
    return prisma.reply.create({
      data,
      include: { author: { select: { id: true, name: true, role: true } } },
    })
  }
}

export const replyRepository = new PrismaReplyRepository()
