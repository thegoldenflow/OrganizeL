# Unexecuted adapter template. Use with results/synthetic.csv only, MRTAnalysis 0.4.1.
# Run after 'python demo.py' from the kit root. No silent dropping of records.
stopifnot(requireNamespace("MRTAnalysis", quietly=TRUE))
stopifnot(as.character(packageVersion("MRTAnalysis"))=="0.4.1")
d <- read.csv("results/synthetic.csv", stringsAsFactors=FALSE)
stopifnot(nrow(d)==1000L, length(unique(d$person))==100L, !anyNA(d))
stopifnot(!anyDuplicated(d[c("person","pair")]), all(table(d$person)==10L))
stopifnot(all(d$z %in% 0:1), all(d$b_ind %in% 0:1), all(d$prob==0.5))
d <- d[order(d$person,d$pair),]
m <- MRTAnalysis::emee(data=d, id="person", outcome="b_ind", treatment="z",
   rand_prob="prob", moderator_formula=~1, control_formula=~1, verbose=FALSE)
rr <- exp(unname(m$fit$beta_hat[1]))
reference <- with(d,mean(b_ind[z==1])/mean(b_ind[z==0]))
stopifnot(is.finite(rr), abs(rr-reference)<1e-5, all(is.finite(m$fit$conf_int_adjusted)))
print(summary(m))
print(c(rr=rr, empirical_rr=reference))
print(exp(m$fit$conf_int_adjusted))
sessionInfo()
