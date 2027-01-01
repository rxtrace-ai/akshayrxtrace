ALTER TABLE public.handsets
  ADD COLUMN IF NOT EXISTS shipment_dispatch_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.handsets.shipment_dispatch_enabled IS
  'Company-admin assigned permission for this handset to dispatch shipments within its assigned plant and production line.';
