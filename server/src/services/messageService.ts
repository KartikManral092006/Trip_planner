import type { PrismaClient } from '../db.ts';

/*
 * The trip's conversation with the agent (GET /trips/:id/messages): members' requests and
 * the agent's summaries. Message text is untrusted; the web app shows it as text only.
 */

/** The newest messages a page shows at once; older ones can be paged in later. */
export const MESSAGES_PAGE = 100;

export interface MessageView {
  id: string;
  role: 'user' | 'agent';
  content: string;
  /** The author of a user message; null for the agent. */
  author: { id: string; displayName: string } | null;
  runId: string | null;
  createdAt: string;
}

export function createMessageService(deps: { prisma: PrismaClient }) {
  const { prisma } = deps;

  /** The latest messages, oldest first. */
  async function listMessages(tripId: string): Promise<MessageView[]> {
    const rows = await prisma.tripMessage.findMany({
      where: { tripId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MESSAGES_PAGE,
      include: { user: { select: { id: true, displayName: true } } },
    });
    return rows.reverse().map((row) => ({
      id: row.id,
      role: row.role,
      content: row.content,
      author: row.user,
      runId: row.runId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  return { listMessages };
}

export type MessageService = ReturnType<typeof createMessageService>;
