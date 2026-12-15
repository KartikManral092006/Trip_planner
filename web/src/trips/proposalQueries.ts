import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client.ts';
import {
  closeProposal,
  listProposals,
  proposalsKey,
  vote,
  type Proposal,
} from '../api/proposals.ts';

/*
 * The group's votes, shown on the Assistant tab. Live events (trips/liveUpdates.ts) mark
 * them out of date when a vote opens, a vote is cast or a vote closes; a person's own vote
 * or close comes back in the answer to it.
 */

export function useProposals(tripId: string) {
  return useQuery({ queryKey: proposalsKey(tripId), queryFn: () => listProposals(tripId) });
}

/** Puts one proposal, as the API answered, into the cached list. */
function useKeepProposal(tripId: string) {
  const queryClient = useQueryClient();
  return (proposal: Proposal) =>
    queryClient.setQueryData<Proposal[]>(proposalsKey(tripId), (proposals) =>
      proposals?.map((known) => (known.id === proposal.id ? proposal : known)),
    );
}

/** Read the votes again when one was closed meanwhile, so the page shows the result. */
function useReadAgainWhenClosed(tripId: string) {
  const queryClient = useQueryClient();
  return (error: Error) => {
    if (error instanceof ApiError && error.code === 'PROPOSAL_CLOSED') {
      void queryClient.invalidateQueries({ queryKey: proposalsKey(tripId) });
    }
  };
}

export function useVote(tripId: string) {
  const keep = useKeepProposal(tripId);
  const readAgain = useReadAgainWhenClosed(tripId);
  return useMutation({
    mutationFn: ({ proposalId, optionId }: { proposalId: string; optionId: string }) =>
      vote(proposalId, optionId),
    onSuccess: keep,
    onError: readAgain,
  });
}

/** Owner only. */
export function useCloseProposal(tripId: string) {
  const keep = useKeepProposal(tripId);
  const readAgain = useReadAgainWhenClosed(tripId);
  return useMutation({
    mutationFn: (proposalId: string) => closeProposal(proposalId),
    onSuccess: keep,
    onError: readAgain,
  });
}
