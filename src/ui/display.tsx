import { type Accessor, createContext, useContext } from "solid-js";
import type { Currency } from "./format";

export interface Display {
  currency: Accessor<Currency>;
  hidden: Accessor<boolean>;
}

export const DisplayContext = createContext<Display>();

export const useDisplay = () => useContext(DisplayContext);
