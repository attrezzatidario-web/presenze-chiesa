// Regole sui permessi dei turni. Le stesse regole sono ripetute
// in apps-script/Code.gs, perché con Google Sheets è il server a deciderle.

export const STATUS = { ASSEGNATO: 'assegnato', CONFERMATO: 'confermato', RIFIUTATO: 'rifiutato' };
export const PRESENCE = { NESSUNA: '', PRESENTE: 'presente', ASSENTE: 'assente' };
export const MIN_PASSWORD = 8;

/**
 * Controlla se `me` può salvare l'assegnazione `next` (nuova o modificata).
 * Lancia un Error con un messaggio in italiano se non è permesso.
 */
export function checkAssignment({ me, next, existing, event, assignments, today }) {
  if (!event) throw new Error('Evento non trovato.');
  if (!Object.values(STATUS).includes(next.status)) throw new Error('Stato non valido.');
  if (!Object.values(PRESENCE).includes(next.presence || '')) throw new Error('Presenza non valida.');
  const need = Number((event.needs || {})[next.roleId] || 0);
  if (!need) throw new Error('Questo ruolo non è previsto per l\'evento.');

  const others = assignments.filter((a) => a.eventId === next.eventId && a.roleId === next.roleId && a.id !== next.id);
  if (others.some((a) => a.userId === next.userId)) throw new Error('Questa persona è già in turno per questo ruolo.');
  const active = others.filter((a) => a.status !== STATUS.RIFIUTATO);
  const wasFree = !existing || existing.status === STATUS.RIFIUTATO;
  if (wasFree && next.status !== STATUS.RIFIUTATO && active.length >= need) throw new Error('I posti per questo ruolo sono già coperti.');

  if (me.isAdmin) return;

  if (event.date < today) throw new Error('Non puoi modificare turni passati.');
  if (next.userId !== me.id) throw new Error('Puoi gestire solo i tuoi turni.');
  if (!(me.roleIds || []).includes(next.roleId)) throw new Error('Non hai questo ruolo.');
  if (existing) {
    if (existing.userId !== me.id) throw new Error('Puoi gestire solo i tuoi turni.');
    if ((next.presence || '') !== (existing.presence || '')) throw new Error('Solo l\'amministratore segna le presenze.');
    if (![STATUS.CONFERMATO, STATUS.RIFIUTATO].includes(next.status)) throw new Error('Stato non valido.');
  } else if (next.status !== STATUS.CONFERMATO || next.presence) {
    throw new Error('Stato non valido.');
  }
}

export function checkAssignmentDelete({ me, existing, event, today }) {
  if (me.isAdmin) return;
  if (!existing || existing.userId !== me.id) throw new Error('Puoi gestire solo i tuoi turni.');
  if (event && event.date < today) throw new Error('Non puoi modificare turni passati.');
}
