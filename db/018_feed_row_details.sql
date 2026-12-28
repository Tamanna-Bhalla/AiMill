ALTER TABLE offer ADD COLUMN description text CHECK (length(description)<=5000),
  ADD COLUMN mrp_paise integer CHECK (mrp_paise>=price_paise);
