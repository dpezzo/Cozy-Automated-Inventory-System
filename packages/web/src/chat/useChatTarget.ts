import { useOutletContext, useParams } from "react-router-dom";
import { isChatTarget, type ChatTarget } from "./chatApi";

/** The single target every chatbot screen works on. It comes from the address bar and is checked against the four known targets. */
export function useChatTarget(): ChatTarget {
  const { target } = useParams();
  if (!isChatTarget(target)) throw new Error("Unknown chatbot target");
  return target;
}

export interface ChatOutletContext {
  /** A screen with unsaved edits calls this so switching to another target asks first. */
  setDirty: (dirty: boolean) => void;
}

export function useChatOutlet(): ChatOutletContext {
  return useOutletContext<ChatOutletContext>();
}
