import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"

import { cn } from "cn"

/** Tabs that switch the content below them; arrow keys move between them. */
export function Tabs(props: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />
}

export function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      activateOnFocus
      data-slot="tabs-list"
      className={cn("flex gap-1 border-b", className)}
      {...props}
    />
  )
}

export function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-tab"
      className={cn(
        "text-muted-foreground hover:text-foreground data-active:text-foreground data-active:border-primary focus-visible:ring-ring/50 -mb-px rounded-t-md border-b-2 border-transparent px-3 py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset data-active:font-medium",
        className,
      )}
      {...props}
    />
  )
}

export function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-panel"
      className={cn(
        "focus-visible:ring-ring/50 rounded-md outline-none focus-visible:ring-3",
        className,
      )}
      {...props}
    />
  )
}
