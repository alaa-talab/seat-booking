'use client';
import { useEffect, useState } from 'react';
import { type Language, TEXTS } from '../lib/texts';
import { Booking } from './booking';
import { NameForm } from './name-form';

const MAX_NAME = 50;

export function App() {
  const [language, setLanguage] = useState<Language>(() => (localStorage.getItem('language') === 'ar' ? 'ar' : 'en'));
  const [user, setUser] = useState(() => localStorage.getItem('name') ?? '');
  // ?event=... shows another event, for example the one the load script made.
  const [eventId] = useState(() => new URLSearchParams(location.search).get('event') ?? 'summer-concert');
  const t = TEXTS[language];

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    localStorage.setItem('language', language);
  }, [language]);

  const saveName = (name: string) => {
    if (name) localStorage.setItem('name', name);
    else localStorage.removeItem('name');
    setUser(name);
  };

  return (
    <>
      <nav className="topbar" aria-label={t.language}>
        {user && (
          <span className="who">
            {t.signedInAs} <bdi>{user}</bdi>
            <button className="link" onClick={() => saveName('')}>{t.changeName}</button>
          </span>
        )}
        <span className="languages">
          <button lang="en" aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button>
          <button lang="ar" aria-pressed={language === 'ar'} onClick={() => setLanguage('ar')}>العربية</button>
        </span>
      </nav>
      <main>
        {user ? (
          <Booking key={user} user={user} eventId={eventId} language={language} />
        ) : (
          <NameForm t={t} maxLength={MAX_NAME} onSave={saveName} />
        )}
      </main>
    </>
  );
}
