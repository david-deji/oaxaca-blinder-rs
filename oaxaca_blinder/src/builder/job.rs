//! A bootstrap that runs a few replicates at a time.
//!
//! [`OaxacaBuilder::run`] and [`OaxacaBuilder::decompose_quantile`] run every replicate inside one
//! call. A single-threaded host that must stay responsive (a browser page without workers) cannot
//! wait that long. [`BootstrapJob`] does the same work in slices: prepare once, run a few
//! replicates per [`step`](BootstrapJob::step), then [`finish`](BootstrapJob::finish).
//!
//! The replicate bodies are the ones in `run` and `decompose_quantile`. Each replicate is a pure
//! function of `(master seed, replicate index, base frames)`, and the aggregation reads the
//! replicates in index order, so a job and a one-shot run give the same numbers. A test in this
//! file compares them field by field.

use std::collections::BTreeSet;

use polars::prelude::*;

use super::{OaxacaBuilder, Rep, RepEstimates, SinglePassResult};
use crate::error::OaxacaError;
use crate::rng::{unit_rng, RngPurpose, DEFAULT_SEED};
use crate::types::OaxacaResults;

/// A decomposition whose bootstrap runs in slices. Built by
/// [`OaxacaBuilder::into_bootstrap_job`].
pub struct BootstrapJob {
    builder: OaxacaBuilder,
    quantile: Option<f64>,
    dummies: Vec<String>,
    df_a: DataFrame,
    df_b: DataFrame,
    point: SinglePassResult,
    master: u64,
    results: Vec<RepEstimates>,
    discard_levels: BTreeSet<String>,
    discarded: usize,
    next: usize,
}

impl OaxacaBuilder {
    /// Prepares a decomposition and returns a job that has run no replicate yet.
    ///
    /// `quantile` is `None` for the mean decomposition ([`run`](Self::run)) and `Some(tau)` for
    /// the RIF quantile decomposition ([`decompose_quantile`](Self::decompose_quantile)).
    /// Everything that run does before its first replicate happens here, so a refusal (a third
    /// group value, a level missing from a group, too few degrees of freedom) is returned here.
    pub fn into_bootstrap_job(self, quantile: Option<f64>) -> Result<BootstrapJob, OaxacaError> {
        self.check_group_values()?;
        self.check_selection_scheme()?;
        let df_dirty = self.dataframe.clone();
        let mut df = self.clean_dataframe(&df_dirty)?;

        let mut dummies = Vec::new();
        for cat_pred in &self.categorical_predictors {
            let series = df.column(cat_pred)?;
            let (made, _, _) = self.create_dummies_manual(series.as_materialized_series())?;
            for s in made.get_columns() {
                dummies.push(s.name().to_string());
            }
            df = df.hstack(made.get_columns())?;
        }

        let groups = self.split_groups(&df)?;
        self.check_level_confinement(
            &groups.df_a,
            &groups.df_b,
            &groups.group_a_name,
            &groups.group_b_name,
        )?;

        let point = match quantile {
            None => self.run_single_pass(&df, &dummies)?,
            Some(q) => {
                let point_df = self
                    .rif_replace_outcome(&groups.df_a, q)?
                    .vstack(&self.rif_replace_outcome(&groups.df_b, q)?)?;
                self.run_single_pass(&point_df, &dummies)?
            }
        };

        let master = self.seed.unwrap_or(DEFAULT_SEED);
        let reps = self.bootstrap_reps;
        Ok(BootstrapJob {
            builder: self,
            quantile,
            dummies,
            df_a: groups.df_a,
            df_b: groups.df_b,
            point,
            master,
            results: Vec::with_capacity(reps),
            discard_levels: BTreeSet::new(),
            discarded: 0,
            next: 0,
        })
    }
}

impl BootstrapJob {
    /// Replicates requested for the whole job.
    pub fn total_reps(&self) -> usize {
        self.builder.bootstrap_reps
    }

    /// Replicates run so far, failed ones included.
    pub fn completed_reps(&self) -> usize {
        self.next
    }

    /// True once every requested replicate has run.
    pub fn is_done(&self) -> bool {
        self.next >= self.builder.bootstrap_reps
    }

    /// Runs up to `max_reps` more replicates, in index order, and returns how many ran.
    pub fn step(&mut self, max_reps: usize) -> usize {
        let end = (self.next + max_reps).min(self.builder.bootstrap_reps);
        let ran = end - self.next;
        for rep in self.next..end {
            match self.one_rep(rep as u64) {
                Rep::Ok(r) => self.results.push(r),
                Rep::Failed(levels) => {
                    self.discarded += 1;
                    self.discard_levels.extend(levels);
                }
            }
        }
        self.next = end;
        ran
    }

    /// One replicate: the body of the loops in `run` and `decompose_quantile`.
    fn one_rep(&self, rep: u64) -> Rep {
        let b = &self.builder;
        let mut rng_a = unit_rng(self.master, RngPurpose::Bootstrap, rep * 2);
        let mut rng_b = unit_rng(self.master, RngPurpose::Bootstrap, rep * 2 + 1);

        let sample_a = b.bootstrap_sample(&self.df_a, &mut rng_a);
        let sample_b = b.bootstrap_sample(&self.df_b, &mut rng_b);
        let (sample_a, sample_b) = match (sample_a, sample_b) {
            (Ok(a), Ok(c)) => (a, c),
            _ => return Rep::Failed(Vec::new()),
        };

        let result = (|| -> Result<SinglePassResult, OaxacaError> {
            let sample_df = match self.quantile {
                None => sample_a.vstack(&sample_b)?,
                Some(q) => {
                    let rif_a = b.rif_replace_outcome(&sample_a, q)?;
                    let rif_b = b.rif_replace_outcome(&sample_b, q)?;
                    rif_a.vstack(&rif_b)?
                }
            };
            b.run_single_pass(&sample_df, &self.dummies)
        })();

        match result {
            Ok(r) => Rep::Ok(RepEstimates::from_pass(&r)),
            Err(_) => Rep::Failed(b.absent_levels(&self.df_a, &self.df_b, &sample_a, &sample_b)),
        }
    }

    /// Runs any replicate still pending and returns the result, the same value `run` (mean) or
    /// `decompose_quantile` (RIF) returns for this builder.
    pub fn finish(mut self) -> OaxacaResults {
        while !self.is_done() {
            self.step(usize::MAX);
        }
        let successful = self.results.len();
        self.builder.aggregate_results(
            &self.point,
            &self.results,
            self.master,
            successful,
            self.discarded,
            &self.discard_levels,
            self.df_a.height(),
            self.df_b.height(),
            self.quantile.map(|_| false),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decomposition::ReferenceCoefficients;

    fn frame() -> DataFrame {
        // 60 rows, two groups, two numeric predictors and one categorical, with noise from a
        // fixed integer recurrence so the test needs no RNG.
        let mut wage = Vec::new();
        let mut edu = Vec::new();
        let mut exp = Vec::new();
        let mut dept = Vec::new();
        let mut gender = Vec::new();
        let mut s: u64 = 12345;
        for i in 0..60u64 {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let noise = ((s >> 33) % 4000) as f64;
            let e = 12.0 + (i % 9) as f64;
            let x = (i % 17) as f64 + 1.0;
            let g = if i % 2 == 0 { "F" } else { "M" };
            let d = ["a", "b", "c"][(i % 3) as usize];
            let bump = if g == "M" { 3000.0 } else { 0.0 };
            wage.push(30000.0 + 1500.0 * e + 400.0 * x + bump + noise);
            edu.push(e);
            exp.push(x);
            dept.push(d);
            gender.push(g);
        }
        df!(
            "wage" => wage,
            "edu" => edu,
            "exp" => exp,
            "dept" => dept,
            "gender" => gender,
        )
        .unwrap()
    }

    fn builder() -> OaxacaBuilder {
        let mut b = OaxacaBuilder::new(frame(), "wage", "gender", "F");
        b.predictors(["edu", "exp"]);
        b.categorical_predictors(["dept"]);
        b.normalize_all_categoricals();
        b.reference_coefficients(ReferenceCoefficients::Pooled);
        b.bootstrap_reps(20);
        b
    }

    fn same(a: &OaxacaResults, b: &OaxacaResults) {
        assert_eq!(a.total_gap().to_bits(), b.total_gap().to_bits());
        let pairs = [
            (a.two_fold().aggregate(), b.two_fold().aggregate()),
            (
                a.two_fold().detailed_explained(),
                b.two_fold().detailed_explained(),
            ),
            (
                a.two_fold().detailed_unexplained(),
                b.two_fold().detailed_unexplained(),
            ),
        ];
        for (xs, ys) in pairs {
            assert_eq!(xs.len(), ys.len());
            for (x, y) in xs.iter().zip(ys) {
                assert_eq!(x.name(), y.name());
                for (u, v) in [
                    (x.estimate(), y.estimate()),
                    (x.std_err(), y.std_err()),
                    (x.p_value(), y.p_value()),
                    (x.ci_lower(), y.ci_lower()),
                    (x.ci_upper(), y.ci_upper()),
                ] {
                    assert_eq!(u.to_bits(), v.to_bits(), "{} differs", x.name());
                }
            }
        }
        let (ma, mb) = (a.run_metadata(), b.run_metadata());
        assert_eq!(ma.bootstrap_reps_requested, mb.bootstrap_reps_requested);
        assert_eq!(ma.bootstrap_reps_succeeded, mb.bootstrap_reps_succeeded);
        assert_eq!(ma.bootstrap_reps_discarded, mb.bootstrap_reps_discarded);
        assert_eq!(ma.fixed_rif, mb.fixed_rif);
    }

    #[test]
    fn sliced_mean_bootstrap_equals_one_shot_run() {
        let one_shot = builder().run().unwrap();
        let mut job = builder().into_bootstrap_job(None).unwrap();
        assert_eq!(job.total_reps(), 20);
        while !job.is_done() {
            assert!(job.step(3) <= 3);
        }
        assert_eq!(job.completed_reps(), 20);
        same(&one_shot, &job.finish());
    }

    #[test]
    fn sliced_quantile_bootstrap_equals_one_shot_run() {
        let one_shot = builder().decompose_quantile(0.5).unwrap();
        let mut job = builder().into_bootstrap_job(Some(0.5)).unwrap();
        while !job.is_done() {
            job.step(7);
        }
        same(&one_shot, &job.finish());
    }

    #[test]
    fn finish_runs_the_replicates_left_and_zero_reps_is_allowed() {
        let one_shot = builder().run().unwrap();
        same(
            &one_shot,
            &builder().into_bootstrap_job(None).unwrap().finish(),
        );
        let mut b = builder();
        b.bootstrap_reps(0);
        let job = b.into_bootstrap_job(None).unwrap();
        assert!(job.is_done());
    }
}
