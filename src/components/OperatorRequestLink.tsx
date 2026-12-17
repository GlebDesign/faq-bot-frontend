import { useState } from 'react';
import { Button } from '../ui';
export function OperatorRequestLink({ id, kind }: { id: string; kind: 'support' | 'package' }) {
  const [message, setMessage] = useState('');
  const path = kind === 'support' ? '/app/platform/support' : '/app/platform/package-requests';
  const url = `${location.origin}/#${path}?id=${encodeURIComponent(id)}`;
  return (
    <div>
      <Button
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setMessage('Ссылка скопирована');
          } catch {
            setMessage('Скопируйте ссылку ниже');
          }
        }}
      >
        Ссылка для оператора
      </Button>
      {message && <p role="status">{message}</p>}
      {message === 'Скопируйте ссылку ниже' && (
        <input
          aria-label="Ссылка для оператора"
          readOnly
          value={url}
          onFocus={(event) => event.target.select()}
        />
      )}
    </div>
  );
}
