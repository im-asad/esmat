import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: 'Cita Admin',
  description: 'Barcelona appointment request management',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
