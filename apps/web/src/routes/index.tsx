import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({ component: Home });

/** Placeholder until the web shell exists. */
function Home() {
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-semibold">DataPilot</h1>
      <p className="mt-2 text-muted-foreground">ถามคำถามกับข้อมูลของคุณด้วยภาษาปกติ</p>
      <p lang="en" className="text-muted-foreground">
        Ask questions about your own databases in natural language.
      </p>
    </main>
  );
}
