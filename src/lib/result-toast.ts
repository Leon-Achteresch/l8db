import { toast } from "sonner";
import { useSettingsStore } from "@/lib/settings";

export const resultToast = toast.success;

toast.success = (message, data) => {
  if (useSettingsStore.getState().successToasts || data?.action || data?.cancel)
    return resultToast(message, data);
  if (data?.id !== undefined) toast.dismiss(data.id);
  return data?.id ?? "";
};
