import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Ecomfy | Real-Time Call Dispatcher',
  description:
    'Live operations dashboard, simultaneous ring agent console, and concurrency simulator for Ecomfy Real-Time Call Dispatcher',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="dark">
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
