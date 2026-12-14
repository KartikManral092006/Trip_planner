import { useId, useState } from 'react';
import type { CreatedInvite, InviteRole } from '../../api/group.ts';
import type { Trip } from '../../api/trips.ts';
import { Choice, ChoiceGroup } from '../../components/Choice.tsx';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { primaryButton, quietButton } from '../../lib/ui.ts';
import { useCreateInvite } from '../../trips/groupQueries.ts';
import { INVITE_ROLE_OPTIONS } from '../../trips/labels.ts';

const ROLES: readonly InviteRole[] = ['viewer', 'editor'];

// Local time, since the link stops working at that moment wherever the person is.
const EXPIRY_FORMAT = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The owner creates invite links (D20, D21). The link is shown once: the server keeps only
 * a hash of its token, so it cannot show it again. A new link can be made at any time.
 */
export function InviteSection({ trip }: { trip: Trip }) {
  const create = useCreateInvite(trip.id);
  const [role, setRole] = useState<InviteRole>('viewer');
  const [invite, setInvite] = useState<CreatedInvite | null>(null);

  return (
    <section aria-labelledby="invite-heading" className="flex flex-col gap-4">
      <h2 id="invite-heading" className="text-xl font-bold">
        Invite people
      </h2>
      <ChoiceGroup legend="People who join with the link are">
        {ROLES.map((option) => (
          <Choice
            key={option}
            type="radio"
            name="inviteRole"
            value={option}
            checked={role === option}
            onChange={() => setRole(option)}
            label={INVITE_ROLE_OPTIONS[option].label}
            description={INVITE_ROLE_OPTIONS[option].description}
          />
        ))}
      </ChoiceGroup>
      {create.isError ? <FormAlert>{create.error.message}</FormAlert> : null}
      <div className="flex flex-col items-start gap-2">
        <button
          type="button"
          className={primaryButton}
          disabled={create.isPending}
          onClick={() => create.mutate(role, { onSuccess: setInvite })}
        >
          {create.isPending ? 'Creating link…' : 'Create invite link'}
        </button>
        <SlowNotice pending={create.isPending} />
      </div>
      {invite ? <InviteLink key={invite.token} invite={invite} /> : null}
    </section>
  );
}

function InviteLink({ invite }: { invite: CreatedInvite }) {
  const inputId = useId();
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  }

  const roleName = INVITE_ROLE_OPTIONS[invite.role].label.toLowerCase();
  return (
    <div className="flex flex-col gap-2 rounded-md border-l-4 border-marigold bg-white p-4">
      <label htmlFor={inputId} className="font-semibold">
        Invite link
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          id={inputId}
          readOnly
          value={invite.url}
          onFocus={(event) => event.target.select()}
          className="h-12 min-w-0 flex-1 rounded-md border border-muted bg-paper px-3 text-ink"
        />
        <button type="button" className={quietButton} onClick={() => void copy()}>
          Copy link
        </button>
      </div>
      <p role="status" className="text-sm font-semibold">
        {copied === 'yes'
          ? 'Copied.'
          : copied === 'failed'
            ? 'Could not copy. Select the link and copy it yourself.'
            : null}
      </p>
      <p className="text-sm">
        Up to {invite.maxUses} people can join as {roleName}s until{' '}
        {EXPIRY_FORMAT.format(new Date(invite.expiresAt))}. Copy it now: it is shown only once. Send
        it only to people you want in the trip.
      </p>
    </div>
  );
}
