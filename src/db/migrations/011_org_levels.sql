-- Proposal 004: a card goes to the raiser's own superior, who need not be the director.
-- For cards of level 'director' (= an agent has to answer, not the CEO): which agent.
-- null = the director, as for every card before this.
ALTER TABLE decisions ADD COLUMN waiting_on bigint REFERENCES agents(id);
