-- Custom SQL migration file, put your code below! --
CREATE INDEX "tariff_lines_search_idx" ON "tariff_lines" USING gin (to_tsvector('english', "full_title")) WHERE "is_leaf";