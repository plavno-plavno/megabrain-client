import { LockGate } from "@/components/workspace-lock";
import { App } from "@/components/app";

export default function Home() {
  return (
    <LockGate>
      <App />
    </LockGate>
  );
}
