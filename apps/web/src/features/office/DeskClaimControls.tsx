import { useId, useState } from 'react';
import type { OfficeDesk } from '@gather/contracts';
import { deskDisplay } from './desk-claims';

export function DeskClaimControls({
  desks,
  pending,
  message,
  changeClaim,
}: {
  desks: readonly OfficeDesk[];
  pending: boolean;
  message: string;
  changeClaim: (desk: OfficeDesk) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState('');
  const inputId = useId();
  const owned = desks.find((desk) => desk.status === 'yours');
  const selected = desks.find((desk) => desk.seatId === selectedId) ?? owned ?? desks[0];
  if (!selected) return null;
  return (
    <div className="office-desk-controls">
      <label htmlFor={inputId}>Personal desks</label>
      <select
        id={inputId}
        value={selected.seatId}
        onChange={(event) => setSelectedId(event.target.value)}
      >
        {desks.map((desk) => (
          <option value={desk.seatId} key={desk.seatId}>
            {desk.label} · {deskDisplay[desk.status].text}
          </option>
        ))}
      </select>
      {selected.status === 'yours' ? (
        <button
          className="dashboard-secondary"
          type="button"
          disabled={pending}
          onClick={() => void changeClaim(selected)}
        >
          Release desk
        </button>
      ) : selected.status === 'available' ? (
        <button
          className="dashboard-secondary"
          type="button"
          disabled={pending || !!owned}
          onClick={() => void changeClaim(selected)}
        >
          Claim desk
        </button>
      ) : null}
      <span role="status">{message}</span>
    </div>
  );
}
