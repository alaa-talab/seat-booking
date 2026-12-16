'use client';
import dynamic from 'next/dynamic';

// The page depends on the browser: local storage, the viewer's timezone and language.
// Rendering it only there avoids a first paint with the server's timezone.
const App = dynamic(() => import('../components/app').then((m) => m.App), { ssr: false });

export default function Page() {
  return <App />;
}
