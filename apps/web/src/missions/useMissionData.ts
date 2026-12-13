import { missionsText } from "../i18n/messages/missions.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";

// One write at a time. Never replay a decision on reconnect. A stale read cannot
// overwrite a newer acknowledgment, or leave stale controls enabled offline.
export function useMissionData<T, C>(fetch: (change?: C) => Promise<T>, source: string) {
  const status = useSyncExternalStore(connection.subscribe, () => connection.getState().status);
  const [data, setData] = useState<T>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const saving = useRef(false);
  const online = status === "open";
  const run = async (change?: C) => {
    if (saving.current || !online) return false;
    const n = ++serial.current;
    saving.current = !!change;
    setPending(true);
    setError("");
    try {
      const answer = await fetch(change);
      if (serial.current !== n) return false;
      setData(answer);
      return true;
    } catch (e) {
      if (serial.current === n)
        setError(e instanceof Error ? e.message : missionsText("noConfirmation"));
      return false;
    } finally {
      if (change) saving.current = false;
      if (serial.current === n) setPending(false);
    }
  };
  useEffect(() => {
    if (online) void run();
    return () => {
      if (!saving.current) serial.current++;
    };
  }, [source, online]);
  return {
    data,
    run,
    busy: pending || !online,
    online,
    error: online ? error : missionsText("offline"),
  };
}
