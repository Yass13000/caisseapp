import { createPortal } from "react-dom"
import { useTheme } from "next-themes"
import { Toaster as Sonner, toast } from "sonner"

// Une erreur doit pouvoir être lue : 0,8 s suffit pour une confirmation, pas pour « Commande déjà encaissée »
const DUREE_ERREUR = 5000
// Au-dessus de toutes les fenêtres : celle du paiement (z 9999999) cachait les erreurs d'encaissement
const AU_DESSUS = 2147483000
const afficherErreur = toast.error
toast.error = (message, options) => afficherErreur(message, { duration: DUREE_ERREUR, ...options })

type ToasterProps = React.ComponentProps<typeof Sonner>

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  // Posés directement sur la page : dans l'application, ils passaient derrière les fenêtres (suivi, stocks, clôture)
  return createPortal(
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      style={{ zIndex: AU_DESSUS }}
      toastOptions={{
        style: { zIndex: AU_DESSUS },
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-secondary group-[.toaster]:text-white group-[.toaster]:border-secondary group-[.toaster]:shadow-lg font-helvetica",
          description: "group-[.toast]:text-white/90 font-helvetica",
          actionButton:
            "group-[.toast]:bg-cream group-[.toast]:text-secondary font-helvetica",
          cancelButton:
            "group-[.toast]:bg-white/20 group-[.toast]:text-white font-helvetica",
          success: "group-[.toaster]:bg-secondary group-[.toaster]:text-white",
          error: "group-[.toaster]:bg-secondary group-[.toaster]:text-white",
          warning: "group-[.toaster]:bg-secondary group-[.toaster]:text-white",
          info: "group-[.toaster]:bg-secondary group-[.toaster]:text-white",
        },
      }}
      {...props}
    />,
    document.body
  )
}

export { Toaster, toast }
