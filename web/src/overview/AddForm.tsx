import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../shared/api.ts';

export function AddForm() {
  const [id, setId] = useState('');
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: api.add,
    onSuccess: () => {
      setId('');
      return queryClient.invalidateQueries({ queryKey: ['competitors'] });
    },
  });
  return (
    <form
      className="add"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate(id.trim());
      }}
    >
      <input placeholder="Competitor id, e.g. acme-crm" aria-label="Competitor id" value={id} onChange={(e) => setId(e.target.value)} />
      <button type="submit" className="primary" disabled={!id.trim() || add.isPending}>
        Track
      </button>
      {add.error && <p className="problem" role="alert">{add.error.message}</p>}
    </form>
  );
}
