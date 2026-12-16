import { useState } from 'react';
import type { Texts } from '../lib/texts';

export function NameForm({ t, maxLength, onSave }: { t: Texts; maxLength: number; onSave: (name: string) => void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="card name-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim());
      }}
    >
      <label htmlFor="name">{t.yourName}</label>
      <input
        id="name"
        dir="auto"
        value={name}
        maxLength={maxLength}
        onChange={(e) => setName(e.target.value)}
        aria-describedby="name-help"
        autoComplete="nickname"
        autoFocus
      />
      <p id="name-help" className="muted">{t.nameHelp}</p>
      <button className="primary" disabled={!name.trim()}>{t.start}</button>
    </form>
  );
}
