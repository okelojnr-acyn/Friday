-- A 360 tour link per unit (Matterport, Kuula and the like): https only.
-- The website shows "Open 360 tour" beside the unit's 360 photos and opens
-- it in a new tab; it's never framed.
ALTER TABLE units ADD COLUMN tour_url TEXT NOT NULL DEFAULT '';
