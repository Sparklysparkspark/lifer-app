import { Navigate } from "react-router-dom";
import { useModes } from "../hooks/useModes";
import { useSettings } from "../hooks/useSettings";

/** Species pages mean nothing without Wildlife: go Home at once, never showing the page. */
export default function WildlifeOnly({ children }: { children: React.ReactNode }) {
  const { settings, error } = useSettings();
  const wildlife = useModes().includes("wildlife");
  if (!settings && !error) return null;
  return wildlife ? children : <Navigate to="/" replace />;
}
