//! Native reference for the single-file pay-gap page tests (issue #125): runs one engine entry
//! point on a CSV file and prints the result as JSON, so the page's browser results can be compared
//! with the same code compiled natively.
//!
//! Run: `cargo run -p pay-equity-engine --example native_request -- <csv> <decompose|optimize> '<params json>'`
//! `params` holds the request fields except `csv_data`, which is read from `<csv>`.

use pay_equity_engine::analysis::{decompose_inner, optimize_inner};
use pay_equity_engine::types::{DecompositionRequest, OptimizationRequest};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 4 {
        eprintln!("usage: native_request <csv> <decompose|optimize> '<params json>'");
        std::process::exit(2);
    }
    let csv = std::fs::read(&args[1]).expect("read csv");
    let mut params: serde_json::Value = serde_json::from_str(&args[3]).expect("params json");
    params["csv_data"] = serde_json::json!(csv);
    let json = match args[2].as_str() {
        "decompose" => {
            let req: DecompositionRequest = serde_json::from_value(params).expect("request");
            serde_json::to_string(&decompose_inner(req).expect("decompose"))
        }
        "optimize" => {
            let req: OptimizationRequest = serde_json::from_value(params).expect("request");
            serde_json::to_string(&optimize_inner(req).expect("optimize"))
        }
        other => {
            eprintln!("unknown entry point {other}");
            std::process::exit(2);
        }
    };
    println!("{}", json.expect("serialise"));
}
