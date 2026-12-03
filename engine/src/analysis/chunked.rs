//! `decompose` in slices, for a host that cannot leave a call running (a page without workers).
//!
//! [`DecompositionJob::start`] does what `decompose_inner` does before its bootstrap, [`step`]
//! runs a few bootstrap replicates, [`finish`] returns the same [`DecompositionResult`].
//! The statistics are the library's ([`oaxaca_blinder::BootstrapJob`]); this module only splits
//! `run_decomposition_on_df` at its one expensive call. It mirrors that function's setup and
//! result assembly, and `job_equals_decompose` in the engine tests pins the two to the same JSON.
//!
//! Compiled only with the `chunked` feature, so the default engine build (and the Meridian
//! blobs) do not carry it.
//!
//! [`step`]: DecompositionJob::step
//! [`finish`]: DecompositionJob::finish

use super::*;
use crate::rows::{read_csv, KeySupply};
use oaxaca_blinder::BootstrapJob;
use serde::Serialize;

/// What a finished job returns: the `decompose` result, and the intervals of the two headline
/// parts, which `DecompositionResult` carries only as a point estimate (plus the standard error of
/// the unexplained part).
#[derive(Serialize, Debug)]
pub struct ChunkedOutput {
    pub result: DecompositionResult,
    /// The two-fold `explained` and `unexplained` parts with bootstrap error, p and interval.
    pub aggregate: Vec<DetailedComponent>,
}

/// A `decompose` request whose bootstrap is run a few replicates at a time.
pub struct DecompositionJob {
    job: BootstrapJob,
    three_fold: bool,
    quantile: Option<f64>,
    ref_coef: ReferenceCoefficients,
    summary: DataSummary,
    support_block: SupportDiagnostics,
    warnings: Vec<DiagnosticWarning>,
    group_outcomes: (Vec<f64>, Vec<f64>),
    analysed_reference: usize,
    analysed_target: usize,
    excluded_rows: Vec<ExcludedRow>,
}

impl DecompositionJob {
    /// Parses the data, runs the point estimate and every check `decompose` runs, and returns a
    /// job with no replicate run. Refusals are returned here, with the text `decompose` gives.
    pub fn start(req: DecompositionRequest) -> Result<Self, String> {
        parse_reference_coefficients(&req)?;

        let mut df = read_csv(&req.csv_data)?;
        let raw_df = df.clone();
        let cast_cols = [&req.outcome_variable]
            .into_iter()
            .chain(req.predictors.iter());
        for col in cast_cols {
            if let Ok(s) = df.column(col) {
                if s.dtype() != &DataType::Float64 {
                    let new_s = s.cast(&DataType::Float64).map_err(|_| {
                        format!("Column '{}' contains non-numeric data but was selected as a continuous variable. Please verify your column selection.", col)
                    })?;
                    if new_s.null_count() > s.null_count() {
                        return Err(format!("Column '{}' contains non-numeric data but was selected as a continuous variable. Please verify your column selection.", col));
                    }
                    df.with_column(new_s).map_err(|e| e.to_string())?;
                }
            } else {
                return Err(format!("Column '{}' not found in dataset.", col));
            }
        }
        Self::start_on_df(df, &req, KeySupply::FromRaw(&raw_df))
    }

    /// The setup of `run_decomposition_on_df` on an already parsed and cast frame.
    fn start_on_df(
        df: DataFrame,
        req: &DecompositionRequest,
        keys: KeySupply<'_>,
    ) -> Result<Self, String> {
        let total_count = df.height();
        let group_col = df.column(&req.group_variable).map_err(|e| e.to_string())?;
        group_col.str().map_err(|e| e.to_string())?;
        let accounting = row_accounting(&df, req)?;

        let mean_over = |rows: &[usize]| -> Result<f64, String> {
            let mut selected = vec![false; total_count];
            for &i in rows {
                selected[i] = true;
            }
            let mask = BooleanChunked::from_slice("analysed".into(), &selected);
            let filtered = df.filter(&mask).map_err(|e| e.to_string())?;
            Ok(filtered
                .column(&req.outcome_variable)
                .map_err(|e| e.to_string())?
                .f64()
                .map_err(|e| e.to_string())?
                .mean()
                .unwrap_or(0.0))
        };
        let summary = DataSummary {
            total_count,
            group_a_count: accounting.reference_rows.len(),
            group_b_count: accounting.target_rows.len(),
            group_a_mean: mean_over(&accounting.reference_rows)?,
            group_b_mean: mean_over(&accounting.target_rows)?,
        };

        let predictors: Vec<&str> = req.predictors.iter().map(|s| s.as_str()).collect();
        let cats_vec: Option<Vec<&str>> = req
            .categorical_predictors
            .as_ref()
            .map(|c| c.iter().map(|s| s.as_str()).collect());
        let reps = req.bootstrap_reps.unwrap_or(100);
        let ref_coef = parse_reference_coefficients(req)?;

        let (support_block, warnings, group_outcomes) = {
            let mut probe = OaxacaBuilder::new(
                df.clone(),
                &req.outcome_variable,
                &req.group_variable,
                &req.reference_group,
            );
            probe.predictors(predictors.iter().copied());
            if let Some(cats) = &cats_vec {
                probe.categorical_predictors(cats.iter().copied());
            }
            let matrices = probe
                .get_data_matrices_with_rows()
                .map_err(crate::rows::matrices_error)?;
            let (support_block, warnings) = support::support_diagnostics(
                &matrices.reference.x,
                &matrices.target.x,
                &matrices.predictor_names,
                &req.predictors,
                Fitted::Both,
                None,
            )?;
            let outcomes = (
                matrices.reference.y.iter().copied().collect::<Vec<f64>>(),
                matrices.target.y.iter().copied().collect::<Vec<f64>>(),
            );
            (support_block, warnings, outcomes)
        };

        let mut builder = OaxacaBuilder::new(
            df,
            &req.outcome_variable,
            &req.group_variable,
            &req.reference_group,
        );
        builder.predictors(predictors.iter().copied());
        builder.reference_coefficients(ref_coef);
        if let Some(cats) = &cats_vec {
            builder.categorical_predictors(cats.iter().copied());
        }
        builder.normalize_all_categoricals();
        builder.bootstrap_reps(reps);
        let job = builder
            .into_bootstrap_job(req.quantile)
            .map_err(|e| e.to_string())?;

        Ok(DecompositionJob {
            job,
            three_fold: req.three_fold.unwrap_or(false) && req.quantile.is_none(),
            quantile: req.quantile,
            ref_coef,
            summary,
            support_block,
            warnings,
            group_outcomes,
            analysed_reference: accounting.reference_rows.len(),
            analysed_target: accounting.target_rows.len(),
            excluded_rows: keys.excluded(&accounting.excluded_rows),
        })
    }

    /// Replicates requested.
    pub fn total_reps(&self) -> usize {
        self.job.total_reps()
    }

    /// Replicates run so far.
    pub fn completed_reps(&self) -> usize {
        self.job.completed_reps()
    }

    /// Runs up to `max_reps` more replicates and returns how many ran.
    pub fn step(&mut self, max_reps: usize) -> usize {
        self.job.step(max_reps)
    }

    /// The result `decompose` returns for the same request, with the headline intervals.
    pub fn finish(self) -> Result<ChunkedOutput, String> {
        let DecompositionJob {
            job,
            three_fold,
            quantile,
            ref_coef,
            summary,
            support_block,
            mut warnings,
            group_outcomes,
            analysed_reference,
            analysed_target,
            excluded_rows,
        } = self;
        let results = job.finish();

        let total = *results.total_gap();
        let mut explained = 0.0;
        let mut unexplained = 0.0;
        let mut interaction = None;
        let mut unexplained_std_err = None;
        let mut d_exp = Vec::new();
        let mut d_unexp = Vec::new();

        let component = |c: &oaxaca_blinder::ComponentResult| DetailedComponent {
            name: c.name().to_string(),
            estimate: *c.estimate(),
            std_err: Some(*c.std_err()),
            p_value: Some(*c.p_value()),
            ci_lower: Some(*c.ci_lower()),
            ci_upper: Some(*c.ci_upper()),
        };

        if three_fold {
            for c in results.three_fold().aggregate() {
                match c.name().as_str() {
                    "endowments" => explained = *c.estimate(),
                    "coefficients" => unexplained = *c.estimate(),
                    "interaction" => interaction = Some(*c.estimate()),
                    _ => {}
                }
            }
        } else {
            let two_fold = results.two_fold();
            for c in two_fold.aggregate() {
                if c.name() == "explained" {
                    explained = *c.estimate();
                } else if c.name() == "unexplained" {
                    unexplained = *c.estimate();
                    unexplained_std_err = Some(*c.std_err());
                }
            }
            d_exp.extend(two_fold.detailed_explained().iter().map(component));
            d_unexp.extend(two_fold.detailed_unexplained().iter().map(component));
        }

        let aggregate: Vec<DetailedComponent> = results
            .two_fold()
            .aggregate()
            .iter()
            .map(component)
            .collect();

        let mut run_metadata = results.run_metadata().clone();
        let method = if quantile.is_some() {
            "rif-quantile"
        } else {
            "oaxaca-blinder-mean"
        };
        stamp_engine_metadata(&mut run_metadata, ref_coef, method);

        let quantile_report = match quantile {
            Some(q) => {
                let (report, qwarnings) =
                    support::quantile_report(q, &group_outcomes.0, &group_outcomes.1, total);
                warnings.extend(qwarnings);
                Some(report)
            }
            None => None,
        };

        let result = DecompositionResult {
            total_gap: total,
            explained_gap: explained,
            unexplained_gap: unexplained,
            interaction_gap: interaction,
            explained_percentage: (explained / total) * 100.0,
            unexplained_percentage: (unexplained / total) * 100.0,
            interaction_percentage: interaction.map(|i| (i / total) * 100.0),
            detailed_explained: d_exp,
            detailed_unexplained: d_unexp,
            data_summary: Some(summary),
            unexplained_standard_error: unexplained_std_err,
            run_metadata,
            unresolved_row_keys: None,
            analysed_reference_count: analysed_reference,
            analysed_target_count: analysed_target,
            excluded_rows,
            adjustments_on_excluded_rows: 0,
            support: support_block,
            warnings,
            quantile_report,
        };
        Ok(ChunkedOutput { result, aggregate })
    }
}

/// `verify_adjustments` in slices: the proposed adjustments are applied to the pay column exactly as
/// `verify_inner` does, then the decomposition of the adjusted pay runs as a [`DecompositionJob`].
pub struct VerificationJob {
    inner: DecompositionJob,
    unresolved_row_keys: usize,
    adjustments_on_excluded_rows: usize,
}

impl VerificationJob {
    /// Applies the adjustments and prepares the decomposition; refusals match `verify_inner`.
    pub fn start(req: VerificationRequest) -> Result<Self, String> {
        let params = &req.decomposition_params;
        parse_reference_coefficients(params)?;
        let mut df = read_csv(&params.csv_data)?;
        let row_keys = crate::row_key::RowKeyTable::build(&df)?;
        let cast_cols = [&params.outcome_variable]
            .into_iter()
            .chain(params.predictors.iter());
        for col in cast_cols {
            if let Ok(s) = df.column(col) {
                if s.dtype() != &DataType::Float64 {
                    let new_s = s
                        .cast(&DataType::Float64)
                        .map_err(|_| format!("Column '{}' contains non-numeric data.", col))?;
                    if new_s.null_count() > s.null_count() {
                        return Err(format!("Column '{}' contains non-numeric data.", col));
                    }
                    df.with_column(new_s).map_err(|e| e.to_string())?;
                }
            } else {
                return Err(format!("Column '{}' not found in dataset.", col));
            }
        }
        let wage_col_name = &params.outcome_variable;
        let wage_series = df.column(wage_col_name).map_err(|e| e.to_string())?;
        let ca = wage_series.f64().map_err(|e| e.to_string())?;
        let mut wage_vec: Vec<Option<f64>> = ca.into_iter().collect();
        let mut unresolved_row_keys: usize = 0;
        let accounting = row_accounting(&df, params)?;
        let analysed = analysed_mask(
            accounting.total_rows,
            &accounting.reference_rows,
            &accounting.target_rows,
        );
        let mut adjustments_on_excluded_rows: usize = 0;
        for adj in &req.adjustments {
            let Some(row_idx) = row_keys.resolve(adj.index, adj.row_key.as_deref()) else {
                unresolved_row_keys += 1;
                continue;
            };
            if !analysed.get(row_idx).copied().unwrap_or(false) {
                adjustments_on_excluded_rows += 1;
                continue;
            }
            if let Some(val) = wage_vec[row_idx] {
                wage_vec[row_idx] = Some(val + adj.value);
            }
        }
        let new_series = Series::new(wage_col_name.as_str().into(), &wage_vec);
        df.with_column(new_series).map_err(|e| e.to_string())?;
        let inner = DecompositionJob::start_on_df(df, params, KeySupply::Ready(&row_keys))?;
        Ok(VerificationJob {
            inner,
            unresolved_row_keys,
            adjustments_on_excluded_rows,
        })
    }

    /// Replicates requested.
    pub fn total_reps(&self) -> usize {
        self.inner.total_reps()
    }

    /// Replicates run so far.
    pub fn completed_reps(&self) -> usize {
        self.inner.completed_reps()
    }

    /// Runs up to `max_reps` more replicates and returns how many ran.
    pub fn step(&mut self, max_reps: usize) -> usize {
        self.inner.step(max_reps)
    }

    /// The result `verify_adjustments` returns for the same request.
    pub fn finish(self) -> Result<DecompositionResult, String> {
        let mut result = self.inner.finish()?.result;
        result.unresolved_row_keys = Some(self.unresolved_row_keys);
        result.adjustments_on_excluded_rows = self.adjustments_on_excluded_rows;
        Ok(result)
    }
}

#[cfg(feature = "wasm")]
mod js {
    use super::*;
    use wasm_bindgen::prelude::*;

    /// The browser handle of a [`DecompositionJob`]: `new ChunkedDecomposition(request)`, then
    /// `step(n)` until `done() === total()`, then `finish()`.
    #[wasm_bindgen]
    pub struct ChunkedDecomposition(DecompositionJob);

    #[wasm_bindgen]
    impl ChunkedDecomposition {
        #[wasm_bindgen(constructor)]
        pub fn new(val: JsValue) -> Result<ChunkedDecomposition, JsValue> {
            let req: DecompositionRequest = serde_wasm_bindgen::from_value(val)?;
            DecompositionJob::start(req)
                .map(ChunkedDecomposition)
                .map_err(|e| JsValue::from_str(&e))
        }

        pub fn total(&self) -> usize {
            self.0.total_reps()
        }

        pub fn done(&self) -> usize {
            self.0.completed_reps()
        }

        pub fn step(&mut self, max_reps: usize) -> usize {
            self.0.step(max_reps)
        }

        pub fn finish(self) -> Result<JsValue, JsValue> {
            let out = self.0.finish().map_err(|e| JsValue::from_str(&e))?;
            Ok(serde_wasm_bindgen::to_value(&out)?)
        }
    }

    /// The browser handle of a [`VerificationJob`], used like [`ChunkedDecomposition`].
    #[wasm_bindgen]
    pub struct ChunkedVerification(VerificationJob);

    #[wasm_bindgen]
    impl ChunkedVerification {
        #[wasm_bindgen(constructor)]
        pub fn new(val: JsValue) -> Result<ChunkedVerification, JsValue> {
            let req: VerificationRequest = serde_wasm_bindgen::from_value(val)?;
            VerificationJob::start(req)
                .map(ChunkedVerification)
                .map_err(|e| JsValue::from_str(&e))
        }

        pub fn total(&self) -> usize {
            self.0.total_reps()
        }

        pub fn done(&self) -> usize {
            self.0.completed_reps()
        }

        pub fn step(&mut self, max_reps: usize) -> usize {
            self.0.step(max_reps)
        }

        pub fn finish(self) -> Result<JsValue, JsValue> {
            let res = self.0.finish().map_err(|e| JsValue::from_str(&e))?;
            Ok(serde_wasm_bindgen::to_value(&res)?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn csv() -> Vec<u8> {
        let mut s = String::from("wage,edu,exp,dept,gender\n");
        let mut x: u64 = 99;
        for i in 0..80u64 {
            x = x
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let noise = ((x >> 33) % 5000) as f64;
            let e = 12 + (i % 9);
            let t = i % 17 + 1;
            let g = if i % 2 == 0 { "F" } else { "M" };
            let d = ["a", "b", "c"][(i % 3) as usize];
            let bump = if g == "M" { 3500.0 } else { 0.0 };
            let w = 30000.0 + 1500.0 * e as f64 + 400.0 * t as f64 + bump + noise;
            s.push_str(&format!("{w},{e},{t},{d},{g}\n"));
        }
        s.into_bytes()
    }

    fn request(quantile: Option<f64>, three_fold: bool) -> DecompositionRequest {
        DecompositionRequest {
            csv_data: csv(),
            outcome_variable: "wage".into(),
            group_variable: "gender".into(),
            reference_group: "F".into(),
            predictors: vec!["edu".into(), "exp".into()],
            categorical_predictors: Some(vec!["dept".into()]),
            three_fold: Some(three_fold),
            quantile,
            reference_coefficients: Some("Pooled".into()),
            bootstrap_reps: Some(15),
        }
    }

    fn json(r: &DecompositionResult) -> String {
        serde_json::to_string(r).unwrap()
    }

    /// The job, run in slices of 4, serialises to the same JSON as `decompose_inner`.
    #[test]
    fn job_equals_decompose() {
        for (q, tf) in [
            (None, false),
            (None, true),
            (Some(0.5), false),
            (Some(0.9), false),
        ] {
            let direct = decompose_inner(request(q, tf)).unwrap();
            let mut job = DecompositionJob::start(request(q, tf)).unwrap();
            assert_eq!(job.total_reps(), 15);
            while job.completed_reps() < job.total_reps() {
                assert!(job.step(4) > 0);
            }
            let out = job.finish().unwrap();
            assert_eq!(json(&direct), json(&out.result), "q={q:?} 3fold={tf}");
            assert_eq!(out.aggregate.len(), 2);
        }
    }

    /// A sliced verification equals `verify_inner` for the same adjustments.
    #[test]
    fn verification_job_equals_verify() {
        let make = || VerificationRequest {
            decomposition_params: request(None, false),
            adjustments: (0..20)
                .map(|i| ProposedAdjustment {
                    index: i * 3,
                    row_key: None,
                    value: 1500.0 + i as f64,
                    predictor_overrides: None,
                })
                .collect(),
            confidence_level: None,
        };
        let direct = verify_inner(make()).unwrap();
        let mut job = VerificationJob::start(make()).unwrap();
        while job.completed_reps() < job.total_reps() {
            assert!(job.step(5) > 0);
        }
        assert_eq!(json(&direct), json(&job.finish().unwrap()));
    }

    #[test]
    fn job_refuses_like_decompose() {
        let mut bad = request(None, false);
        bad.reference_coefficients = None;
        let a = decompose_inner(bad).unwrap_err();
        let mut bad = request(None, false);
        bad.reference_coefficients = None;
        assert_eq!(a, DecompositionJob::start(bad).err().unwrap());
    }

    #[test]
    fn zero_reps_runs_no_slice() {
        let mut req = request(None, false);
        req.bootstrap_reps = Some(0);
        let job = DecompositionJob::start(req).unwrap();
        assert_eq!(job.total_reps(), 0);
        assert!(job.finish().is_ok());
    }
}
