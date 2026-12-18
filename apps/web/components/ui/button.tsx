import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
const variants = cva(
  'btn inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-50',
  {
    variants: { variant: { default: 'primary', outline: 'outline-btn', ghost: 'ghost' } },
    defaultVariants: { variant: 'outline' },
  },
)
export function Button({
  asChild,
  variant,
  className,
  ...props
}: ComponentProps<'button'> & { asChild?: boolean; variant?: 'default' | 'outline' | 'ghost' }) {
  const Comp = asChild ? Slot : 'button'
  return <Comp className={variants({ variant, className })} {...props} />
}
