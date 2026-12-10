module axis_afifo #(
    parameter DATA_WIDTH = 8  ,
    parameter DEPTH      = 128,
    parameter CDC_LEVEL  = 2  ,
    parameter HAS_TLAST  = 0
) (
    input  clk_m    ,
    input  rst_n_m  ,
    input  clk_s    ,
    input  rst_n_s  ,
    axis_if.master m,
    axis_if.slave s
);
endmodule
