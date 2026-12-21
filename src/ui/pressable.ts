import type { KeyboardEvent } from "react";

/**
 * Props that make a list row open something: a click, or Return / Space from the keyboard. For rows
 * whose layout a <button> would break; the row is announced as a button.
 */
export function pressable(onPress: () => void, label: string) {
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": label,
    "aria-haspopup": "dialog" as const,
    className: "pressable",
    onClick: onPress,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onPress();
      }
    },
  };
}
