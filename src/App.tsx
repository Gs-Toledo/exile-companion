import { APP_NAME } from './domain/constants';

export function App() {
  return (
    <main className="flex h-screen flex-col items-center justify-center bg-zinc-950 p-6 text-zinc-100">
      <h1 className="text-lg font-semibold tracking-tight">{APP_NAME}</h1>
      <p className="mt-2 text-center text-sm text-zinc-400">
        Foundation initialized. Ready for Phase 1 modules.
      </p>
    </main>
  );
}
